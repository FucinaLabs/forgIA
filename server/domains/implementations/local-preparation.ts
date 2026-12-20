import type pg from "pg";
import { GitFailure } from "../repositories/diagnostics";
import { exclusionFileRules } from "../repositories/exclusions";
import {
  cloneImplementationWorkspace,
  discardCloneResource,
  reserveCloneResource,
} from "../repositories/git-workspace";
import { withJobLease, type JobLease } from "./lease";
import type {
  PreparationExecutor,
  PreparationResource,
} from "./preparation-executor";
import { temporaryGitToken } from "./preparation-secrets";
import { publicationCredentials } from "./publication-source";
import { ImplRuntimeError } from "./transport";

export function discardLocalResource(r: PreparationResource) {
  return discardCloneResource(
    r.organizationId,
    r.projectId,
    r.implementationId,
    r.resourceId,
  );
}

export function localPreparation(
  pool: pg.Pool,
  job: JobLease,
): PreparationExecutor {
  return {
    // Only the exclusive allocation of two empty directories needs the
    // ordering barrier against retirement. Never hold a lock across Git.
    async reserve(r, signal) {
      await withJobLease(pool, job, async (db) => {
        const needed = await db.query<{ id: string }>(
          `SELECT r.id FROM forgia_repository r JOIN forgia_implementation_repo link
          ON r.id=link.repository_id WHERE link.implementation_id=$1 AND r.project_id=$2
          AND r.visibility='private' AND r.token_encrypted IS NULL`,
          [r.implementationId, r.projectId],
        );
        if (needed.rows.some((repo) => !temporaryGitToken(job.id, repo.id)))
          throw new ImplRuntimeError("git-token-required");
        signal.throwIfAborted();
        await reserveCloneResource(
          r.organizationId,
          r.projectId,
          r.implementationId,
          r.resourceId,
        );
      });
    },
    discard: discardLocalResource,
    async clone(request, signal) {
      const {
        jobId,
        organizationId,
        projectId,
        implementationId,
        resourceId,
        repositoryId,
        linkId,
        baseBranch,
        branchName,
      } = request;
      const { revision, ...remote } = await withJobLease(
        pool,
        job,
        async (db) => {
          const source = await publicationCredentials(
            db,
            organizationId,
            projectId,
            implementationId,
            { id: linkId, repository_id: repositoryId },
            temporaryGitToken(jobId, repositoryId),
          );
          return source;
        },
      ).catch((error) => {
        if (
          error instanceof Error &&
          "statusCode" in error &&
          error.statusCode === 422
        )
          throw new ImplRuntimeError("git-token-required");
        throw error;
      });
      signal.throwIfAborted();
      try {
        const result = await cloneImplementationWorkspace({
          orgId: organizationId,
          projectId,
          implementationId,
          resourceId,
          repositoryId,
          baseBranch,
          branchName,
          signal,
          ...remote,
        });
        const rules = await exclusionFileRules(result.workspaceDir);
        return { revision, baseCommit: result.baseCommit, rules };
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof GitFailure) {
          if (error.reason === "authentication" || error.reason === "access")
            throw new ImplRuntimeError("git-auth");
          if (error.reason === "timeout")
            throw new ImplRuntimeError("git-clone-timeout");
        }
        throw new ImplRuntimeError("git-clone-failed");
      }
    },
  };
}
