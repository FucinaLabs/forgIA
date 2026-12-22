import { ImplRuntimeError } from "./transport";
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { withJobLease, type JobLease } from "./lease";
import { inspectPatch, patchCheckAllowsPush } from "./patch-check";
import { appendImplementationCheckpoint } from "./store";
import type { ImplementationPatchCheck } from "../../../shared/schemas/implementations";
import {
  workspaceRef,
  scopeOf,
  type WorkspaceExecutor,
  type CommitExecutor,
} from "./execution";
import { localWorkspace, localCommit } from "./local-workspace";
import { snapshotSchema } from "../../../shared/schemas/execution";
import { gitObjectId } from "../../../shared/schemas/implementations";
import { diffDigest } from "../repositories/git-diff";
import {
  deleteEncryptedDiffArtifact,
  readEncryptedDiffArtifact,
  writeEncryptedDiffArtifact,
} from "./artifact-storage";
import type {
  StoredImplementationRepoRow,
  StoredImplementationRow,
} from "./store";

async function readSnapshot(
  job: JobLease,
  repo: StoredImplementationRepoRow,
  policy: StoredImplementationRow["ai_exclusion_policy"],
  workspace: WorkspaceExecutor,
) {
  const rules = policy.repositories.find(
    (item) => item.id === repo.repository_id,
  )?.rules;
  if (!repo.repository_id || !rules)
    throw new Error("review-repository-unavailable");
  job.signal?.throwIfAborted();
  const raw = await workspace
    .snapshot(workspaceRef(scopeOf(job), repo), repo.base_commit, rules)
    .catch(() => null);
  if (raw === null) return null;
  const snapshot = snapshotSchema.safeParse(raw).data;
  if (
    !snapshot ||
    snapshot.headCommit !== repo.base_commit ||
    snapshot.stats.diffDigest !== diffDigest(snapshot.diffText) ||
    !!snapshot.diffText !== snapshot.stats.filesChanged > 0
  )
    throw new ImplRuntimeError("review-invalid");
  return snapshot;
}

export async function captureDiffSnapshots(
  orgDb: pg.Pool,
  job: JobLease,
  repos: StoredImplementationRepoRow[],
  policy: StoredImplementationRow["ai_exclusion_policy"],
  checkpoint?: (db: pg.PoolClient) => Promise<void>,
  previous: StoredImplementationRepoRow[] = repos,
  workspace: WorkspaceExecutor = localWorkspace,
): Promise<string> {
  const sources = new Map(previous.map((repo) => [repo.id, { ...repo }]));
  const summaries: string[] = [];
  const prepared: {
    repo: StoredImplementationRepoRow;
    stats: StoredImplementationRepoRow["diff_stats"];
    head: string | null;
    version: string | null;
  }[] = [];
  let committing = false;
  try {
    for (const repo of repos) {
      const snapshot = await readSnapshot(job, repo, policy, workspace);
      const version = snapshot?.diffText ? randomUUID() : null;
      if (version && snapshot)
        await writeEncryptedDiffArtifact(
          job.organization_id,
          job.implementation_id,
          repo.id,
          snapshot.diffText,
          version,
        );
      prepared.push({
        repo,
        stats: snapshot?.stats ?? null,
        head: snapshot?.headCommit ?? null,
        version,
      });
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
    // Files have private, immutable names. Only a committed pointer makes
    // a version visible. Keep all repositories and the coder outcome together.
    await withJobLease(orgDb, job, async (db) => {
      for (const { repo, stats, head, version } of prepared) {
        const source = sources.get(repo.id);
        if (!source) throw Error("review-repository-unavailable");
        const updated = await db.query(
          `UPDATE forgia_implementation_repo SET diff_stats=$2, head_commit=$3,
         has_diff_artifact=$4, diff_artifact_id=$5, workspace_generation=$6
       WHERE id=$1 AND implementation_id=$7 AND repository_id=$8 AND push_state<>'pushed'
         AND workspace_resource IS NOT DISTINCT FROM $9
         AND workspace_generation IS NOT DISTINCT FROM $10
         AND diff_artifact_id IS NOT DISTINCT FROM $11
         AND has_diff_artifact=$12`,
          [
            repo.id,
            stats,
            head,
            !!version,
            version,
            repo.workspace_generation,
            job.implementation_id,
            repo.repository_id,
            source.workspace_resource,
            source.workspace_generation,
            source.diff_artifact_id,
            source.has_diff_artifact,
          ],
        );
        if (!updated.rowCount) throw Error("review-repository-unavailable");
      }
      await checkpoint?.(db);
      committing = true;
    });
  } catch (error) {
    // If COMMIT may have reached PostgreSQL, the candidate could be live.
    if (!committing)
      for (const { repo, version } of prepared) {
        if (version)
          await deleteEncryptedDiffArtifact(
            job.organization_id,
            job.implementation_id,
            repo.id,
            version,
          ).catch(() => undefined);
      }
    throw error;
  }
  for (const { repo, version, stats, head } of prepared) {
    repo.diff_stats = stats;
    repo.head_commit = head;
    const retired = sources.get(repo.id);
    if (retired?.has_diff_artifact)
      await deleteEncryptedDiffArtifact(
        job.organization_id,
        job.implementation_id,
        repo.id,
        retired.diff_artifact_id,
      ).catch(() => undefined);
    repo.has_diff_artifact = !!version;
    repo.diff_artifact_id = version;
  }
  return summaries.join("\n\n").slice(0, 64_000);
}

async function readReview(
  orgId: string,
  implementationId: string,
  repo: StoredImplementationRepoRow,
) {
  const stats = repo.diff_stats;
  if (!stats || repo.has_diff_artifact !== stats.filesChanged > 0)
    throw Error("review-invalid");
  const diffText = repo.has_diff_artifact
    ? await readEncryptedDiffArtifact(
        orgId,
        implementationId,
        repo.id,
        repo.diff_artifact_id,
      )
    : "";
  return { stats, diffText, baseCommit: repo.base_commit };
}

// Git and encrypted artifact I/O stay outside the lease transaction. The
// reviewer copy is reconstructed privately with protected originals restored.
export async function verifyReviewTrees(
  job: JobLease,
  repos: StoredImplementationRepoRow[],
  workspace: WorkspaceExecutor = localWorkspace,
) {
  try {
    for (const repo of repos) {
      job.signal?.throwIfAborted();
      if (!repo.repository_id) throw Error("review-invalid");
      await workspace.verify(
        workspaceRef(scopeOf(job), repo),
        await readReview(job.organization_id, job.implementation_id, repo),
      );
    }
  } catch {
    throw new ImplRuntimeError("review-invalid");
  }
}

// Bind the verdict to the same set of rows while the attempt still owns
// both locks. A changed artifact pointer also invalidates a delayed reply.
export async function lockReviewEvidence(
  db: pg.PoolClient,
  implementationId: string,
  repos: StoredImplementationRepoRow[],
) {
  const current = (
    await db.query<StoredImplementationRepoRow>(
      "SELECT * FROM forgia_implementation_repo WHERE implementation_id=$1 AND push_state<>'pushed' FOR SHARE",
      [implementationId],
    )
  ).rows;
  if (!repos.length || repos.length !== current.length)
    throw new ImplRuntimeError("review-invalid");
  return repos.map((repo) => {
    const row = current.find((item) => item.id === repo.id);
    const stats = repo.diff_stats;
    if (
      !row ||
      !stats?.reviewTree ||
      !stats.diffDigest ||
      row.repository_id !== repo.repository_id ||
      row.base_commit !== repo.base_commit ||
      row.workspace_resource !== repo.workspace_resource ||
      row.workspace_generation !== repo.workspace_generation ||
      row.diff_artifact_id !== repo.diff_artifact_id ||
      row.has_diff_artifact !== repo.has_diff_artifact ||
      row.diff_stats?.reviewTree !== stats.reviewTree ||
      row.diff_stats.diffDigest !== stats.diffDigest ||
      row.diff_stats.truncated !== stats.truncated ||
      row.diff_stats.filesChanged !== stats.filesChanged
    )
      throw new ImplRuntimeError("review-invalid");
    return {
      repositoryId: repo.repository_id,
      baseCommit: repo.base_commit,
      tree: stats.reviewTree,
      diffDigest: stats.diffDigest,
    };
  });
}

// Check the immutable objects, not a command or test report from an agent.
// Persist failed checks before pausing. A stale attempt cannot publish evidence.
export async function verifyCompletion(
  orgDb: pg.Pool,
  job: JobLease,
  repos: StoredImplementationRepoRow[],
  workspace: WorkspaceExecutor = localWorkspace,
) {
  await verifyReviewTrees(job, repos, workspace);
  const checks: ImplementationPatchCheck[] = [];
  for (const repo of repos) {
    job.signal?.throwIfAborted();
    checks.push(await inspectPatch(job, repo, workspace));
  }
  const passed = checks.every((check) => check.status === "passed");
  const skipped = checks.every((check) => check.status === "skipped");
  await withJobLease(orgDb, job, async (db, row) => {
    await lockReviewEvidence(db, job.implementation_id, repos);
    for (const check of checks) {
      await db.query(
        `UPDATE forgia_implementation_repo SET diff_stats=jsonb_set(diff_stats,'{patchCheck}',$3::jsonb)
         WHERE implementation_id=$1 AND repository_id=$2 AND push_state<>'pushed'`,
        [job.implementation_id, check.repositoryId, JSON.stringify(check)],
      );
    }
    await appendImplementationCheckpoint(db, {
      id: randomUUID(),
      implementationId: job.implementation_id,
      jobId: job.id,
      cycle: row.cycle_count,
      phase: "verify",
      status: passed ? "completed" : skipped ? "aborted" : "failed",
      summary: passed
        ? "Controllo Git superato."
        : skipped
          ? "Controllo Git disattivato."
          : "Controllo Git non superato.",
      payload: { checks },
    });
  });
  if (
    checks.some(
      (check) => check.mode === "required" && check.status !== "passed",
    )
  )
    throw new ImplRuntimeError("patch-check-failed");
}

export async function prepareReviewedPublication(
  orgId: string,
  projectId: string,
  implementationId: string,
  targets: StoredImplementationRepoRow[],
  branch: string,
  message: string,
  executor: CommitExecutor = localCommit,
) {
  const commits = new Map<string, string>();
  for (const repo of targets) {
    if (!repo.repository_id)
      return { repo, errorCode: "git-push-failed" } as const;
    const ref = workspaceRef(
      { organizationId: orgId, projectId, implementationId },
      repo,
    );
    if (!(await executor.exists(ref)))
      return { repo, errorCode: "workspace-missing" } as const;
    if (!patchCheckAllowsPush(repo))
      return { repo, errorCode: "patch-check-failed" } as const;
    try {
      const review = await readReview(orgId, implementationId, repo);
      const result = await executor.commit(ref, branch, message, review);
      commits.set(repo.id, gitObjectId.parse(result.commitSha));
    } catch {
      return { repo, errorCode: "review-invalid" } as const;
    }
  }
  return { commits } as const;
}
