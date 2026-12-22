import type { ImplementationPatchCheck } from "../../../shared/schemas/implementations";
import { patchResultSchema } from "../../../shared/schemas/execution";
import type { PoolClient } from "pg";
import { getConfig } from "../../lib/config";
import { workspaceRef, scopeOf, type WorkspaceExecutor } from "./execution";
import { localWorkspace } from "./local-workspace";
import type { JobLease } from "./lease";
import type { StoredImplementationRepoRow } from "./store";
import { ImplRuntimeError } from "./transport";

type Outcome = Pick<ImplementationPatchCheck, "exitCode" | "status">;
type ReviewedRepository = Pick<
  StoredImplementationRepoRow,
  | "repository_id"
  | "base_commit"
  | "workspace_generation"
  | "workspace_resource"
  | "diff_stats"
>;

export async function inspectPatch(
  job: JobLease,
  repo: ReviewedRepository,
  workspace: WorkspaceExecutor = localWorkspace,
): Promise<ImplementationPatchCheck> {
  const repositoryId = repo.repository_id;
  const stats = repo.diff_stats;
  if (!repositoryId || !stats?.reviewTree || !stats.diffDigest)
    throw new ImplRuntimeError("review-invalid");
  const mode = getConfig().implementation.patchCheck;
  const startedAt = new Date().toISOString();
  const start = performance.now();
  const result: Outcome =
    mode === "off"
      ? { status: "skipped", exitCode: null }
      : patchResultSchema.parse(
          await workspace.check(
            workspaceRef(scopeOf(job), repo),
            repo.base_commit,
            stats.reviewTree,
            job.signal,
          ),
        );
  return {
    kind: "git-diff-check",
    mode,
    jobId: job.id,
    repositoryId,
    startedAt,
    durationMs: Math.round(performance.now() - start),
    baseCommit: repo.base_commit,
    tree: stats.reviewTree,
    diffDigest: stats.diffDigest,
    status: result.status,
    exitCode: result.exitCode,
  };
}

// A change in installation policy also applies to previously prepared work.
// An older preview can be checked again by submitting a follow-up.
export function patchCheckAllowsPush(repo: ReviewedRepository) {
  const stats = repo.diff_stats;
  const check = stats?.patchCheck;
  if (
    check &&
    (check.kind !== "git-diff-check" ||
      check.repositoryId !== repo.repository_id ||
      check.baseCommit !== repo.base_commit ||
      check.tree !== stats.reviewTree ||
      check.diffDigest !== stats.diffDigest)
  )
    return false;
  return (
    getConfig().implementation.patchCheck !== "required" ||
    (check?.status === "passed" &&
      check.exitCode === 0 &&
      (check.mode === "report" || check.mode === "required"))
  );
}

export async function hasPatchEvidence(
  db: PoolClient,
  implementationId: string,
  targets: ReviewedRepository[],
) {
  if (!targets.every(patchCheckAllowsPush)) return false;
  const checks = targets.flatMap((repo) =>
    repo.diff_stats?.patchCheck ? [repo.diff_stats.patchCheck] : [],
  );
  if (!checks.length) return true;
  // A mutable summary alone is not proof. Match every receipt against the
  // job's durable checkpoint, scoped to this implementation and tenant.
  const missing = await db.query(
    `SELECT 1 FROM jsonb_array_elements($2::jsonb) AS expected(receipt)
     WHERE NOT EXISTS (
       SELECT 1 FROM forgia_implementation_checkpoint c
       WHERE c.implementation_id=$1 AND c.phase='verify'
         AND c.job_id::text=expected.receipt->>'jobId'
         AND c.payload->'checks' @> jsonb_build_array(expected.receipt)
     ) LIMIT 1`,
    [implementationId, JSON.stringify(checks)],
  );
  return missing.rowCount === 0;
}
