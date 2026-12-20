import type pg from "pg";
import type { ProjectCapabilityId } from "../../../shared/access/projects";
import type { ProjectRecord } from "../../../shared/types/projects";
import { fail } from "../../lib/security";
import { assertRequestSection } from "../access/section";

export const projectSelect = `SELECT p.id::text, p.client_id::text AS "clientId", c.name AS "clientName", p.name, p.description, p.revision,
 EXISTS (SELECT 1 FROM forgia_project_photo WHERE project_id=p.id) AS "hasPhoto",
 EXISTS (SELECT 1 FROM forgia_client_photo WHERE client_id=c.id) AS "clientHasPhoto", c.revision AS "clientRevision",
  p.access_revision AS "accessRevision", p.archived_at IS NOT NULL AS "wasArchived",
  CASE WHEN p.deleted_at IS NOT NULL THEN 'trash' WHEN p.archived_at IS NOT NULL THEN 'archived' ELSE 'active' END AS state,
  EXISTS (SELECT 1 FROM forgia_project_participation WHERE project_id = p.id AND person_id = u.id) AS participant,
  EXISTS (SELECT 1 FROM forgia_project_person WHERE project_id = p.id AND person_id = u.id AND is_project_admin) AS "isProjectAdmin",
  COALESCE((SELECT jsonb_agg(id ORDER BY id) FROM forgia_project_capability WHERE forgia_project_has_capability(p.id, u.id, id)), '[]'::jsonb) AS capabilities
  FROM forgia_project p JOIN forgia_client c ON c.id = p.client_id CROSS JOIN "user" u WHERE u.id = $1`;
export const projectVisible = `forgia_project_can_read(p.id,u.id)`;
export async function readProject(
  db: pg.PoolClient,
  actorId: string,
  id: string,
): Promise<ProjectRecord> {
  const row = (
    await db.query<ProjectRecord>(
      `${projectSelect} AND p.id = $2 AND ${projectVisible}`,
      [actorId, id],
    )
  ).rows[0];
  if (!row) fail(404, "Progetto non trovato.");
  return row;
}
export function assertProjectCapability(
  project: ProjectRecord,
  capabilityId: ProjectCapabilityId,
) {
  if (!project.capabilities.includes(capabilityId))
    fail(403, "Il tuo ruolo non consente questa operazione sul progetto.");
}
export function assertProjectRevision(actual: number, expected: number) {
  if (actual !== expected)
    fail(
      409,
      "Il progetto o i suoi permessi sono stati modificati. Chiudi il modulo e aggiorna i dati prima di riprovare.",
    );
}
export function assertProjectEditable(
  project: ProjectRecord,
  allowTrash = false,
) {
  if (project.state !== "active" && !(allowTrash && project.state === "trash"))
    fail(
      409,
      "Il progetto è in sola lettura. Ripristinalo o riattivalo prima di modificarlo.",
    );
}
export async function lockProjects(db: pg.PoolClient) {
  await db.query("SELECT pg_advisory_xact_lock(50481501)");
  await assertRequestSection(db);
}
export async function assertClientProjectCreation(
  db: pg.PoolClient,
  actorId: string,
  clientId: string,
) {
  const row = (
    await db.query<{ active: boolean }>(
      `SELECT c.deleted_at IS NULL AS active FROM forgia_client c CROSS JOIN "user" u WHERE c.id = $1 AND u.id = $2
    AND forgia_client_has_capability(c.id, u.id, 'client.projects.create')`,
      [clientId, actorId],
    )
  ).rows[0];
  if (!row) fail(403, "Non puoi creare progetti su questo cliente.");
  if (!row.active)
    fail(409, "Ripristina il cliente prima di aggiungere progetti.");
}
export async function projectAudit(
  db: pg.PoolClient,
  actorId: string | null,
  action: string,
  id: string,
  details: {
    personId?: string;
    repositoryId?: string;
    interviewId?: string;
    implementationId?: string;
    knowledgeId?: string;
    capabilityId?: ProjectCapabilityId;
    profileId?: string;
    clientId?: string;
  } = {},
) {
  await db.query(
    "INSERT INTO forgia_audit (actor_id, action, target_id, details) VALUES ($1, $2, $3, $4)",
    [actorId, action, id, details],
  );
}
export async function bumpProject(db: pg.PoolClient, id: string) {
  await db.query(
    "UPDATE forgia_project SET revision = revision + 1, updated_at = now() WHERE id = $1",
    [id],
  );
}
