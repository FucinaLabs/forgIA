import type pg from "pg";
import { transaction } from "../../lib/database";
import {
  commitWorkspaceChanges,
  implementationWorkspacePath,
  readWorkspaceDiff,
  workspaceExists,
} from "../repositories/git-workspace";
import {
  deleteEncryptedDiffArtifact,
  readEncryptedDiffArtifact,
  writeEncryptedDiffArtifact,
} from "./artifact-storage";
import type {
  StoredImplementationRepoRow,
  StoredImplementationRow,
} from "./store";

interface ReviewJob {
  id: string;
  organization_id: string;
  project_id: string;
  implementation_id: string;
  lease_token: string;
}

export async function captureDiffSnapshots(
  orgDb: pg.Pool,
  job: ReviewJob,
  repos: StoredImplementationRepoRow[],
  policy: StoredImplementationRow["ai_exclusion_policy"],
): Promise<string> {
  const summaries: string[] = [];
  for (const repo of repos) {
    const rules = policy.repositories.find(
      (item) => item.id === repo.repository_id,
    )?.rules;
    if (!repo.repository_id || !rules)
      throw new Error("review-repository-unavailable");
    const dir = implementationWorkspacePath(
      job.organization_id,
      job.project_id,
      job.implementation_id,
      repo.repository_id,
    );
    const snapshot = await readWorkspaceDiff(
      dir,
      repo.base_commit,
      rules,
    ).catch(() => null);
    // Serialize the short local artifact replacement and metadata update with
    // ownership changes. No Git, model or external requests under this lock.
    await transaction(async (db) => {
      const owned = await db.query(
        `SELECT 1 FROM public.forgia_implementation_job j
         JOIN forgia_implementation i ON i.id = j.implementation_id AND i.project_id = j.project_id
         WHERE j.id = $1 AND j.lease_token = $2 AND j.organization_id = $3
           AND j.project_id = $4 AND j.implementation_id = $5
           AND j.state = 'running' AND i.state = 'running' AND NOT j.cancel_requested
           AND j.lease_expires_at > clock_timestamp()
         FOR UPDATE OF j, i`,
        [
          job.id,
          job.lease_token,
          job.organization_id,
          job.project_id,
          job.implementation_id,
        ],
      );
      if (!owned.rowCount) throw new Error("review-lease-lost");
      if (snapshot?.diffText) {
        await writeEncryptedDiffArtifact(
          job.organization_id,
          job.implementation_id,
          repo.id,
          snapshot.diffText,
        );
      } else {
        await deleteEncryptedDiffArtifact(
          job.organization_id,
          job.implementation_id,
          repo.id,
        );
      }
      const updated = await db.query(
        `UPDATE forgia_implementation_repo
         SET diff_stats = $2::jsonb, head_commit = $3, has_diff_artifact = $4
         WHERE id = $1 AND implementation_id = $5 AND repository_id = $6`,
        [
          repo.id,
          snapshot ? JSON.stringify(snapshot.stats) : null,
          snapshot?.headCommit ?? null,
          !!snapshot?.diffText,
          job.implementation_id,
          repo.repository_id,
        ],
      );
      if (!updated.rowCount) throw new Error("review-repository-unavailable");
    }, orgDb);
    if (!snapshot) {
      summaries.push(
        `Repository ${repo.repository_name}: diff non disponibile. Pubblicazione bloccata.`,
      );
      continue;
    }
    const { stats, diffText } = snapshot;
    summaries.push(
      `Repository ${repo.repository_name}: ${stats.filesChanged} file, +${stats.insertions} -${stats.deletions}` +
        (diffText ? `\n${diffText.slice(0, 12_000)}` : ""),
    );
  }
  return summaries.join("\n\n").slice(0, 64_000);
}

export async function prepareReviewedPublication(
  orgId: string,
  projectId: string,
  implementationId: string,
  targets: StoredImplementationRepoRow[],
  branch: string,
  message: string,
) {
  const commits = new Map<string, string>();
  for (const repo of targets) {
    if (!repo.repository_id)
      return { repo, errorCode: "git-push-failed" } as const;
    const dir = implementationWorkspacePath(
      orgId,
      projectId,
      implementationId,
      repo.repository_id,
    );
    if (!(await workspaceExists(dir)))
      return { repo, errorCode: "workspace-missing" } as const;
    try {
      const needsArtifact = (repo.diff_stats?.filesChanged ?? 0) > 0;
      if (!repo.diff_stats || repo.has_diff_artifact !== needsArtifact)
        throw new Error("review-invalid");
      const diffText = repo.has_diff_artifact
        ? await readEncryptedDiffArtifact(orgId, implementationId, repo.id)
        : "";
      const result = await commitWorkspaceChanges(dir, branch, message, {
        stats: repo.diff_stats,
        diffText,
        baseCommit: repo.base_commit,
      });
      commits.set(repo.id, result.commitSha);
    } catch {
      return { repo, errorCode: "review-invalid" } as const;
    }
  }
  return { commits } as const;
}
