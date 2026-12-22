import { randomUUID } from "node:crypto";
import type pg from "pg";
import { emitImplementationEvent } from "./events";
import { AccessRevoked } from "./execution-access";
import { captureImplementationPolicy } from "./file-policy";
import { LeaseInterrupted, withJobLease, type JobLease } from "./lease";
import {
  cloneReceiptSchema,
  type CloneReceipt,
  type PreparationExecutor,
} from "./preparation-executor";
import {
  appendImplementationCheckpoint,
  type StoredImplementationRepoRow,
} from "./store";

const active = new Map<string, AbortController>();
export function cancelLocalPreparation(leaseToken: string) {
  active.get(leaseToken)?.abort(new LeaseInterrupted("cancelled"));
}

type Target = Pick<
  StoredImplementationRepoRow,
  "id" | "repository_id" | "base_branch"
>;
type Prepared = CloneReceipt & { id: string; repositoryId: string };

export async function prepareRepositories(
  pool: pg.Pool,
  job: JobLease & { signal: AbortSignal },
  executor: PreparationExecutor,
) {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, job.signal]);
  active.set(job.lease_token, controller);
  const scope = {
    organizationId: job.organization_id,
    projectId: job.project_id,
    implementationId: job.implementation_id,
  };
  try {
    const { targets, resourceId, branchName } = await withJobLease(
      pool,
      job,
      async (db, row) => {
        if (row.current_phase !== "prepare")
          throw new LeaseInterrupted("lease-lost");
        const targets = (
          await db.query<Target>(
            `SELECT id,repository_id,base_branch FROM forgia_implementation_repo
        WHERE implementation_id=$1 AND base_commit IS NULL ORDER BY lower(repository_name),id`,
            [row.id],
          )
        ).rows;
        if (
          !targets.length ||
          targets.length !== row.ai_exclusion_policy.repositories.length
        )
          throw new AccessRevoked();
        const resource = (
          await db.query<{ resource_id: string }>(
            `INSERT INTO forgia_preparation_cleanup
        (project_id,implementation_id,job_id,lease_token,runner_id) VALUES($1,$2,$3,$4,$5) RETURNING resource_id`,
            [
              job.project_id,
              row.id,
              job.id,
              job.lease_token,
              job.runner_id ?? null,
            ],
          )
        ).rows[0]!;
        return {
          targets,
          resourceId: resource.resource_id,
          branchName: row.branch_name,
        };
      },
    );
    const resource = { ...scope, resourceId };
    await executor.reserve(resource, signal);
    const results: Prepared[] = [];
    for (const target of targets) {
      const repositoryId = target.repository_id;
      if (!repositoryId) throw new AccessRevoked();
      signal.throwIfAborted();
      const result = await executor.clone(
        {
          ...resource,
          jobId: job.id,
          linkId: target.id,
          repositoryId,
          branchName,
          baseBranch: target.base_branch,
        },
        signal,
      );
      signal.throwIfAborted();
      results.push({
        ...cloneReceiptSchema.parse(result),
        id: target.id,
        repositoryId,
      });
      if (results.length < targets.length) {
        await withJobLease(pool, job, async (db) => {
          await db.query(
            "UPDATE forgia_implementation SET prepared_repositories=$2,updated_at=now() WHERE id=$1",
            [scope.implementationId, results.length],
          );
        });
        emitImplementationEvent(scope.organizationId, scope.implementationId, {
          type: "state",
          state: "running",
          phase: "prepare",
        });
      }
    }
    await withJobLease(pool, job, async (db, row) => {
      if (row.current_phase !== "prepare" || row.branch_name !== branchName)
        throw new AccessRevoked();
      const policy = await captureImplementationPolicy(
        db,
        scope.projectId,
        row.ai_exclusion_policy,
        new Map(results.map((r) => [r.repositoryId, r.rules])),
      );
      for (const result of results) {
        const selected = await db.query(
          `UPDATE forgia_implementation_repo link
          SET workspace_resource=$1,base_commit=$2,head_commit=$2,repository_revision=r.revision
          FROM forgia_repository r WHERE link.implementation_id=$3 AND link.id=$4 AND link.base_commit IS NULL
          AND link.repository_id=r.id AND r.id=$5 AND r.revision=$6 AND r.project_id=$7`,
          [
            resourceId,
            result.baseCommit,
            row.id,
            result.id,
            result.repositoryId,
            result.revision,
            job.project_id,
          ],
        );
        if (selected.rowCount !== 1) throw new AccessRevoked();
      }
      const accepted = await db.query(
        "DELETE FROM forgia_preparation_cleanup WHERE resource_id=$1 AND job_id=$2 AND lease_token=$3",
        [resourceId, job.id, job.lease_token],
      );
      if (accepted.rowCount !== 1) throw new LeaseInterrupted("lease-lost");
      await db.query(
        `UPDATE forgia_implementation SET current_phase='supervisor',prepared_repositories=$2,
        ai_exclusion_policy=$3,preparation_ticket_stamp=NULL,revision=revision+1,updated_at=now() WHERE id=$1`,
        [row.id, results.length, JSON.stringify(policy)],
      );
      await appendImplementationCheckpoint(db, {
        id: randomUUID(),
        implementationId: row.id,
        jobId: job.id,
        cycle: 0,
        phase: "prepare",
        status: "completed",
        summary: `Workspace clonato per ${results.length} repository sul branch ${branchName}.`,
        payload: {
          repositories: results.map((r) => ({
            id: r.repositoryId,
            baseCommit: r.baseCommit,
          })),
        },
      });
    });
  } finally {
    active.delete(job.lease_token);
  }
}
