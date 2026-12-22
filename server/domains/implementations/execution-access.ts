import type { ImplementationExecutor } from "./execution";
import { preparationAuthorized } from "./preparation-access";
import { fail } from "../../lib/security";
import { implementationPolicyCurrent } from "./file-policy";
import type pg from "pg";
import { currentOrganizationId } from "../../lib/database";
import type { JobLease } from "./lease";

export class AccessRevoked extends Error {
  constructor() {
    super("access-revoked");
  }
}

export interface ExecutionAccess {
  pool: pg.Pool;
  provider?: string;
  managed?: boolean;
  rules?: ImplementationExecutor["rules"];
}

// Keep only identities and revisions across the external preparation. Row
// locks are released with each short transaction, before ticket and Git I/O.
export async function selectedConnections(
  db: pg.PoolClient,
  actor: string,
  providers: string[],
) {
  const selected = [...new Set(providers)];
  const rows = await db.query<{
    provider: string;
    instance: string;
    revision: number;
  }>(
    "SELECT provider,connection_instance AS instance,revision FROM forgia_ai_connection WHERE owner_id=$1 AND provider=ANY($2::text[]) ORDER BY provider FOR SHARE",
    [actor, selected],
  );
  if (rows.rowCount !== selected.length)
    fail(409, "Il collegamento AI è cambiato. Aggiorna i dati.");
  return rows.rows;
}

// Only provider instance identifiers and revisions are retained. The next
// explicit owner command can select new connections or a transferred client.
export async function pinExecutionAccess(
  db: Pick<pg.PoolClient, "query">,
  projectId: string,
  implementationId: string,
) {
  const result = await db.query(
    `UPDATE forgia_implementation i SET execution_client_id=p.client_id,
    execution_connections=coalesce((
      SELECT jsonb_object_agg(provider,connection_instance::text||':'||revision::text)
      FROM forgia_ai_connection WHERE owner_id=i.owner_id
    ),'{}'::jsonb)
    FROM forgia_project p WHERE i.id=$1 AND i.project_id=$2 AND p.id=i.project_id`,
    [implementationId, projectId],
  );
  if (result.rowCount !== 1) throw new AccessRevoked();
}

// The project and membership commands take the exclusive counterpart of
// this lock. Always take it before the implementation and queue row locks.
export async function lockExecutionAccess(db: pg.PoolClient) {
  await db.query("SELECT pg_advisory_xact_lock_shared(50481501)");
}

export async function assertExecutionAccess(
  db: pg.PoolClient,
  job: JobLease,
  access: ExecutionAccess,
) {
  if ((await currentOrganizationId(db)) !== job.organization_id)
    throw new AccessRevoked();
  if (access.managed) {
    const allowed = await db.query(
      `SELECT 1 FROM public.forgia_runner_binding b JOIN public.forgia_implementation_job j
     ON j.runner_id=b.runner_id AND j.organization_id=b.organization_id
     WHERE j.id=$1 AND j.runner_id=$2 AND j.lease_token=$3 AND b.enabled AND b.live_until>clock_timestamp()
     AND j.started_at>=b.authorized_at`,
      [job.id, job.runner_id, job.lease_token],
    );
    if (!allowed.rowCount) throw new AccessRevoked();
  }
  const grant = (
    await db.query<{
      current_phase: string;
      execution_connections: Record<string, string> | null;
    }>(
      `
    SELECT i.current_phase,i.execution_connections FROM forgia_project p
    JOIN forgia_client c ON c.id=p.client_id
    JOIN forgia_implementation i ON i.project_id=p.id
    JOIN public."user" u ON u.id=i.owner_id
    WHERE p.id=$1 AND i.id=$2 AND u.id=$3 AND u."twoFactorEnabled"
      AND (u."isAdmin" OR EXISTS(SELECT 1 FROM public.forgia_organization_member
          WHERE organization_id=$4 AND person_id=u.id))
      AND forgia_project_has_capability(p.id,u.id,'project.update')
      AND p.archived_at IS NULL AND p.deleted_at IS NULL AND c.deleted_at IS NULL
      AND i.execution_client_id=p.client_id
      AND NOT EXISTS (
        SELECT 1 FROM forgia_implementation_repo link
        LEFT JOIN forgia_repository r ON r.id=link.repository_id AND r.project_id=i.project_id
        LEFT JOIN public.forgia_repository_key k ON k.id=r.id AND k.organization_id=$4
        WHERE link.implementation_id=i.id AND link.push_state<>'pushed'
          AND (k.id IS NULL OR link.source_identity_hash IS DISTINCT FROM k.identity_hash
            OR r.reference_branch IS DISTINCT FROM link.base_branch OR r.revision<link.repository_revision))
    FOR SHARE OF p,c,u`,
      [
        job.project_id,
        job.implementation_id,
        job.owner_id,
        job.organization_id,
      ],
    )
  ).rows[0];
  if (!grant?.execution_connections) throw new AccessRevoked();
  if (grant.current_phase === "prepare") {
    if (!(await preparationAuthorized(db, job))) throw new AccessRevoked();
    return;
  }
  if (
    !(await implementationPolicyCurrent(
      db,
      {
        organizationId: job.organization_id,
        projectId: job.project_id,
        implementationId: job.implementation_id,
      },
      access.rules,
    ))
  )
    throw new AccessRevoked();
  if (access.provider) {
    const connection = (
      await db.query<{ stamp: string }>(
        `
     SELECT connection_instance::text||':'||revision::text AS stamp FROM forgia_ai_connection
     WHERE owner_id=$1 AND provider=$2 FOR SHARE`,
        [job.owner_id, access.provider],
      )
    ).rows[0];
    const expected = grant.execution_connections[access.provider];
    if (!connection || expected !== connection.stamp) throw new AccessRevoked();
  }
}
