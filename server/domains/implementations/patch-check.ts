import type { ImplementationPatchCheck } from "../../../shared/schemas/implementations";
import type { PoolClient } from "pg";
import { getConfig } from "../../lib/config";
import { GitFailure } from "../repositories/diagnostics";
import {
  checkGitPatch,
  implementationWorkspacePath,
} from "../repositories/git-workspace";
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

async function executeCheck(
  mode: ImplementationPatchCheck["mode"],
  dir: string,
  base: string,
  tree: string,
  signal?: AbortSignal,
): Promise<Outcome> {
  if (mode === "off") return { status: "skipped", exitCode: null };
  try {
    const exitCode = await checkGitPatch(dir, base, tree, signal);
    signal?.throwIfAborted();
    if (exitCode === 0) return { status: "passed", exitCode };
    if (exitCode === 2) return { status: "failed", exitCode };
    return { status: "unavailable", exitCode };
  } catch (error) {
    if (signal?.aborted) return { status: "cancelled", exitCode: null };
    if (error instanceof GitFailure && error.reason === "timeout")
      return { status: "timeout", exitCode: null };
    return { status: "unavailable", exitCode: null };
  }
}

export async function inspectPatch(
  job: JobLease,
  repo: ReviewedRepository,
): Promise<ImplementationPatchCheck> {
  const repositoryId = repo.repository_id;
  const stats = repo.diff_stats;
  if (!repositoryId || !stats?.reviewTree || !stats.diffDigest)
    throw new ImplRuntimeError("review-invalid");
  const dir = implementationWorkspacePath(
    job.organization_id,
    job.project_id,
    job.implementation_id,
    repositoryId,
    repo.workspace_generation,
    repo.workspace_resource,
  );
  const mode = getConfig().implementation.patchCheck;
  const startedAt = new Date().toISOString();
  const start = performance.now();
  const result = await executeCheck(
    mode,
    dir,
    repo.base_commit,
    stats.reviewTree,
    job.signal,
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
    ...result,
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
