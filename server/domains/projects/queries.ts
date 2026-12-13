import { transaction } from "../../lib/database";
import type {
  ProjectClients,
  ProjectList,
  ProjectListInput,
} from "../../../shared/types/projects";
import { projectSelect, projectVisible, readProject } from "./policy";

export function getProject(actorId: string, id: string) {
  return transaction((db) => readProject(db, actorId, id));
}
export function listProjectClients(
  actorId: string,
  q: string,
  page: number,
): Promise<ProjectClients> {
  return transaction(async (db) => {
    const items = (
      await db.query<ProjectClients["items"][number]>(
        `SELECT c.id::text, c.name FROM forgia_client c CROSS JOIN "user" u
      WHERE u.id = $1 AND c.deleted_at IS NULL AND strpos(lower(c.name), lower($2)) > 0
      AND forgia_client_has_capability(c.id, u.id, 'client.projects.create')
      ORDER BY lower(c.name), c.id LIMIT 20 OFFSET $3`,
        [actorId, q, (page - 1) * 20],
      )
    ).rows;
    return { items, page, pageSize: 20 };
  });
}
export function listProjects(
  actorId: string,
  input: ProjectListInput,
): Promise<ProjectList> {
  const pageSize = input.pageSize ?? 20;
  return transaction(async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const condition = ` AND ${projectVisible} AND strpos(lower(p.name || ' ' || p.description || ' ' || c.name), lower($2)) > 0
      AND ($3 = 'all' OR CASE WHEN p.deleted_at IS NOT NULL THEN 'trash' WHEN p.archived_at IS NOT NULL THEN 'archived' ELSE 'active' END = $3)
      AND ($4::uuid IS NULL OR p.client_id = $4)
      AND strpos(lower(p.name), lower($5)) > 0 AND strpos(lower(p.description), lower($6)) > 0 AND strpos(lower(c.name), lower($7)) > 0
      AND ($8::uuid IS NULL OR EXISTS (SELECT 1 FROM forgia_ticketing_connection tc WHERE tc.project_id = p.id AND tc.system_id = $8))`;
    const params = [
      actorId,
      input.q,
      input.state,
      input.clientId || null,
      input.name || "",
      input.description || "",
      input.clientName || "",
      input.ticketingSystemId || null,
    ];
    const total = (
      await db.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM (${projectSelect}${condition}) visible_projects`,
        params,
      )
    ).rows[0]!.total;
    const items = (
      await db.query<ProjectList["items"][number]>(
        `${projectSelect}${condition} ORDER BY lower(p.name), p.id LIMIT $10 OFFSET $9`,
        [...params, (input.page - 1) * pageSize, pageSize],
      )
    ).rows;
    const canCreate = Boolean(
      (
        await db.query(
          `SELECT 1 FROM forgia_client c CROSS JOIN "user" u WHERE u.id = $1 AND c.deleted_at IS NULL
      AND ($2::uuid IS NULL OR c.id = $2) AND forgia_client_has_capability(c.id, u.id, 'client.projects.create') LIMIT 1`,
          [actorId, input.clientId || null],
        )
      ).rowCount,
    );
    return { items, total, page: input.page, pageSize, canCreate };
  });
}
