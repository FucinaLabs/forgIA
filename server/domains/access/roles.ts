import type pg from "pg";
import type {
  RoleFields,
  RoleUpdate,
  RoleCatalog,
  SystemRoleRecord,
  RoleReference,
  RolePeople,
} from "../../../shared/types/users";
import { systemRoleCatalog } from "../../../shared/access/system-roles";
import { transaction } from "../../lib/database";
import { fail } from "../../lib/security";

async function assertAdmin(db: pg.PoolClient, actorId: string) {
  if (
    !(
      await db.query('SELECT 1 FROM "user" WHERE id=$1 AND "isAdmin"', [
        actorId,
      ])
    ).rowCount
  )
    fail(403, "Permesso amministrativo revocato.");
}
export function listRoles(actorId: string): Promise<RoleCatalog> {
  return transaction(async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await assertAdmin(db, actorId);
    const counts = (
      await db.query<Record<string, number>>(`SELECT
      (SELECT count(*)::int FROM "user" WHERE "isInstallationAdmin" AND id NOT LIKE 'preview:%') AS "system-installation-admin",
      (SELECT count(*)::int FROM "user" WHERE "isAdmin" AND NOT "isInstallationAdmin" AND id NOT LIKE 'preview:%') AS "system-company-admin",
      (SELECT count(DISTINCT m.person_id)::int FROM forgia_client_manager m JOIN "user" u ON u.id=m.person_id WHERE u.id NOT LIKE 'preview:%') AS "system-client-manager",
      (SELECT count(DISTINCT p.person_id)::int FROM forgia_project_person p JOIN "user" u ON u.id=p.person_id WHERE p.is_project_admin AND u.id NOT LIKE 'preview:%') AS "system-project-admin",
      (SELECT count(DISTINCT p.person_id)::int FROM forgia_project_participation p JOIN forgia_project_person pp USING(project_id,person_id) JOIN "user" u ON u.id=p.person_id WHERE NOT pp.is_project_admin AND u.id NOT LIKE 'preview:%') AS "system-participant"`)
    ).rows[0]!;
    const systemRoles: SystemRoleRecord[] = systemRoleCatalog.map((role) => ({
      ...role,
      assigned: counts[role.id]!,
      revision: 0,
      capabilityIds: [],
    }));
    return { items: [], systemRoles };
  });
}
export function listRolePeople(
  actorId: string,
  scope: RoleReference["scope"],
  id: string,
): Promise<RolePeople> {
  return transaction(async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await assertAdmin(db, actorId);
    const role = systemRoleCatalog.find(
      (role) => role.id === id && role.scope === scope,
    );
    if (!role) fail(404, "Ruolo non trovato.");
    if (scope === "installation" || scope === "company") {
      const predicate =
        scope === "installation"
          ? 'u."isInstallationAdmin"'
          : 'u."isAdmin" AND NOT u."isInstallationAdmin"';
      const items = (
        await db.query<RolePeople["items"][number]>(
          `SELECT u.id,u.name,u.email,u."isInstallationAdmin",'[]'::jsonb AS projects FROM "user" u WHERE u.id NOT LIKE 'preview:%' AND (${predicate}) ORDER BY lower(u.name),u.email,u.id`,
        )
      ).rows;
      return { role, items };
    }
    if (scope === "client") {
      const items = (
        await db.query<
          RolePeople["items"][number]
        >(`SELECT u.id,u.name,u.email,u."isInstallationAdmin",'[]'::jsonb AS projects,
        jsonb_agg(jsonb_build_object('id',c.id::text,'name',c.name) ORDER BY lower(c.name),c.id) AS clients
        FROM forgia_client_manager m JOIN "user" u ON u.id=m.person_id JOIN forgia_client c ON c.id=m.client_id
        WHERE u.id NOT LIKE 'preview:%' GROUP BY u.id,u.name,u.email,u."isInstallationAdmin" ORDER BY lower(u.name),u.email,u.id`)
      ).rows;
      return { role, items };
    }
    const predicate =
      id === "system-participant"
        ? "NOT a.is_project_admin"
        : "a.is_project_admin";
    const items = (
      await db.query<
        RolePeople["items"][number]
      >(`SELECT u.id,u.name,u.email,u."isInstallationAdmin",
      jsonb_agg(jsonb_build_object('id',p.id::text,'name',p.name,'clientName',c.name,'participating',true) ORDER BY lower(c.name),lower(p.name),p.id) AS projects
      FROM forgia_project_person a JOIN forgia_project_participation part USING(project_id,person_id) JOIN "user" u ON u.id=a.person_id
      JOIN forgia_project p ON p.id=a.project_id JOIN forgia_client c ON c.id=p.client_id
      WHERE u.id NOT LIKE 'preview:%' AND (${predicate}) GROUP BY u.id,u.name,u.email,u."isInstallationAdmin" ORDER BY lower(u.name),u.email,u.id`)
    ).rows;
    return { role, items };
  });
}
export async function saveRole(
  _actorId: string,
  _fields: RoleFields,
  _update?: { id: string; revision: RoleUpdate["revision"] },
) {
  fail(
    410,
    "I ruoli sono predefiniti. Le capability configurabili sono state rimosse.",
  );
}
export async function saveSystemRole(
  _actorId: string,
  _id: string,
  _revision: number,
  _capabilityIds: string[],
) {
  fail(
    410,
    "I ruoli sono predefiniti. Le capability configurabili sono state rimosse.",
  );
}
