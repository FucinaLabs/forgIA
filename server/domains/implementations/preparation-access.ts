import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { systemContext } from "../ticketing/systems";
import type { JobLease } from "./lease";

export function ticketStamp(
  context: Awaited<ReturnType<typeof systemContext>>,
) {
  return createHash("sha256")
    .update(context.id)
    .update(context.credentialRevision ?? context.encryptedKey!)
    .digest("hex");
}

// No external calls, including Jira token renewal, inside the lease.
export async function preparationAuthorized(db: PoolClient, job: JobLease) {
  const grant = (
    await db.query<{
      system_id: string;
      preparation_ticket_stamp: string;
      system_revision: number;
    }>(
      `
    SELECT t.system_id,i.preparation_ticket_stamp,i.system_revision
    FROM forgia_implementation i
    JOIN forgia_ticketing_connection t ON t.id=i.connection_id AND t.project_id=i.project_id
      AND t.revision=i.connection_revision
    WHERE i.id=$1 AND NOT EXISTS (
      SELECT FROM (
        SELECT i.default_provider AS provider
        UNION SELECT value->>'provider' FROM jsonb_each(i.role_models)
      ) selected LEFT JOIN forgia_ai_connection a ON a.provider=selected.provider AND a.owner_id=i.owner_id
      WHERE a.provider IS NULL OR (i.execution_connections->>selected.provider)
         IS DISTINCT FROM a.connection_instance::text||':'||a.revision::text
    ) FOR SHARE OF t`,
      [job.implementation_id],
    )
  ).rows[0];
  if (!grant) return false;
  try {
    const current = await systemContext(
      db,
      job.owner_id,
      grant.system_id,
      true,
      false,
    );
    return (
      current.revision === grant.system_revision &&
      ticketStamp(current) === grant.preparation_ticket_stamp
    );
  } catch (error) {
    if (error instanceof Error && "statusCode" in error) return false;
    throw error;
  }
}
