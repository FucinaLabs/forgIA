import type pg from "pg";
import { composeRunnerId } from "./placement";
import { discardLocalResource } from "./local-preparation";
import type { PreparationExecutor } from "./preparation-executor";

// Retired attempts cannot be revived. Acceptance deletes the receipt while
// holding the job lock, so a lost COMMIT acknowledgement is harmless.
export async function reclaimPreparations(
  pool: pg.Pool,
  organizationId: string,
  leaseToken?: string,
  discard: NonNullable<PreparationExecutor["discard"]> = discardLocalResource,
  runnerId = composeRunnerId,
) {
  const tasks = await pool.query<{
    resource_id: string;
    project_id: string;
    implementation_id: string;
  }>(
    `
    WITH due AS (
      SELECT p.resource_id FROM forgia_preparation_cleanup p
      WHERE coalesce(p.runner_id,$4::uuid)=$3 AND p.next_attempt_at<=now() AND ($2::uuid IS NULL OR p.lease_token=$2)
        AND NOT EXISTS (SELECT FROM public.forgia_implementation_job j WHERE j.organization_id=$1
           AND j.id=p.job_id AND j.state='running' AND j.lease_token=p.lease_token)
        AND NOT EXISTS (SELECT FROM forgia_implementation_repo r WHERE r.implementation_id=p.implementation_id
          AND r.workspace_resource=p.resource_id)
      ORDER BY p.next_attempt_at LIMIT 32 FOR UPDATE OF p SKIP LOCKED
    )
    UPDATE forgia_preparation_cleanup p SET next_attempt_at=now()+interval '10 minutes'
    FROM due WHERE p.resource_id=due.resource_id RETURNING p.resource_id,p.project_id,p.implementation_id`,
    [organizationId, leaseToken ?? null, runnerId, composeRunnerId],
  );
  for (const task of tasks.rows) {
    try {
      await discard({
        organizationId,
        projectId: task.project_id,
        implementationId: task.implementation_id,
        resourceId: task.resource_id,
      });
    } catch {
      // Keep the durable task even after partial removal.
      continue;
    }
    await pool.query(
      "DELETE FROM forgia_preparation_cleanup WHERE resource_id=$1",
      [task.resource_id],
    );
  }
}
