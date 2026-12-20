import { createHash } from "node:crypto";
import type pg from "pg";
import type {
  RoleAssignments,
  RoleAssignmentsInput,
} from "../../../shared/types/assignments";
import { transaction, identityTransaction } from "../../lib/database";
import { auditInstallation, fail } from "../../lib/security";

async function assertAdmin(db: pg.PoolClient, actorId: string) {
  const actor = (
    await db.query<{ isInstallationAdmin: boolean }>(
      'SELECT "isInstallationAdmin" FROM "user" WHERE id=$1 AND "isAdmin"',
      [actorId],
    )
  ).rows[0];
  if (!actor) fail(403, "Permesso amministrativo revocato.");
  return actor;
}
async function snapshot(
  db: pg.PoolClient,
  companyId: string,
  personId: string,
) {
  const person = (
    await db.query<
      RoleAssignments["person"] & {
        installationAdmin: boolean;
        companyAdmin: boolean;
      }
    >(
      `
    SELECT u.id,u.name,u.email,u."isInstallationAdmin" AS "installationAdmin",coalesce(m.is_admin,false) AS "companyAdmin"
    FROM "user" u LEFT JOIN public.forgia_organization_member m ON m.person_id=u.id AND m.organization_id=$2
    WHERE u.id=$1 AND u.id NOT LIKE 'preview:%'`,
      [personId, companyId],
    )
  ).rows[0];
  if (!person) fail(404, "Persona non trovata.");
  const clientIds = (
    await db.query<{ id: string }>(
      "SELECT client_id::text AS id FROM forgia_client_manager WHERE person_id=$1 ORDER BY client_id",
      [personId],
    )
  ).rows.map((row) => row.id);
  const projects = (
    await db.query<{ id: string; admin: boolean }>(
      `SELECT pp.project_id::text AS id,pp.is_project_admin AS admin FROM forgia_project_person pp
    JOIN forgia_project_participation part USING(project_id,person_id) WHERE pp.person_id=$1 ORDER BY pp.project_id`,
      [personId],
    )
  ).rows;
  const value = {
    installationAdmin: person.installationAdmin,
    companyAdmin: person.companyAdmin,
    clientIds,
    projectAdminIds: projects.filter((row) => row.admin).map((row) => row.id),
    projectParticipantIds: projects
      .filter((row) => !row.admin)
      .map((row) => row.id),
  };
  const version = createHash("sha256")
    .update(JSON.stringify({ companyId, personId, ...value }))
    .digest("hex");
  return {
    person: { id: person.id, name: person.name, email: person.email },
    assignments: { ...value, version },
  };
}
export function getRoleAssignments(
  actorId: string,
  companyId: string,
  personId: string,
): Promise<RoleAssignments> {
  return transaction(async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const actor = await assertAdmin(db, actorId);
    const current = await snapshot(db, companyId, personId);
    const clients = (
      await db.query<RoleAssignments["clients"][number]>(
        "SELECT id::text,name,deleted_at IS NOT NULL AS deleted FROM forgia_client ORDER BY lower(name),id",
      )
    ).rows;
    const projects = (
      await db.query<
        RoleAssignments["projects"][number]
      >(`SELECT p.id::text,p.name,c.name AS "clientName",
      CASE WHEN p.deleted_at IS NOT NULL THEN 'trash' WHEN p.archived_at IS NOT NULL THEN 'archived' ELSE 'active' END AS state
      FROM forgia_project p JOIN forgia_client c ON c.id=p.client_id ORDER BY lower(c.name),lower(p.name),p.id`)
    ).rows;
    return {
      ...current,
      clients,
      projects,
      canAssignInstallation: actor.isInstallationAdmin,
    };
  });
}
export function saveRoleAssignments(
  actorId: string,
  companyId: string,
  personId: string,
  input: RoleAssignmentsInput,
) {
  return identityTransaction(companyId, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(50481501)");
    const actor = await assertAdmin(db, actorId);
    const current = await snapshot(db, companyId, personId);
    if (current.assignments.version !== input.version)
      fail(409, "I ruoli sono cambiati. Riapri la scheda prima di riprovare.");
    if (!actor.isInstallationAdmin && current.assignments.installationAdmin)
      fail(
        403,
        "Solo un amministratore di ForgIA può modificare i ruoli di un amministratore globale.",
      );
    if (
      !actor.isInstallationAdmin &&
      input.installationAdmin !== current.assignments.installationAdmin
    )
      fail(
        403,
        "Solo un amministratore di ForgIA può modificare questa nomina.",
      );
    if (input.installationAdmin !== current.assignments.installationAdmin) {
      if (
        !input.installationAdmin &&
        !(
          await db.query(
            'SELECT 1 FROM public."user" WHERE "isAdmin" AND id<>$1 AND id NOT LIKE \'preview:%\' LIMIT 1',
            [personId],
          )
        ).rowCount
      )
        fail(409, "Deve rimanere almeno un amministratore di ForgIA.");
      await db.query('UPDATE public."user" SET "isAdmin"=$2 WHERE id=$1', [
        personId,
        input.installationAdmin,
      ]);
      await auditInstallation(
        db,
        actorId,
        input.installationAdmin ? "admin.granted" : "admin.revoked",
        personId,
      );
    }
    const validClients = (
      await db.query<{ id: string; deleted: boolean }>(
        "SELECT id::text,deleted_at IS NOT NULL AS deleted FROM forgia_client WHERE id=ANY($1::uuid[])",
        [input.clientIds],
      )
    ).rows;
    if (
      validClients.length !== input.clientIds.length ||
      validClients.some(
        (row) => row.deleted && !current.assignments.clientIds.includes(row.id),
      )
    )
      fail(400, "Cliente non disponibile per l’assegnazione.");
    const allProjectIds = [
      ...input.projectAdminIds,
      ...input.projectParticipantIds,
    ];
    const validProjects = (
      await db.query<{ id: string; deleted: boolean }>(
        "SELECT id::text,deleted_at IS NOT NULL AS deleted FROM forgia_project WHERE id=ANY($1::uuid[])",
        [allProjectIds],
      )
    ).rows;
    const previousProjects = [
      ...current.assignments.projectAdminIds,
      ...current.assignments.projectParticipantIds,
    ];
    if (
      validProjects.length !== allProjectIds.length ||
      validProjects.some(
        (row) => row.deleted && !previousProjects.includes(row.id),
      )
    )
      fail(400, "Progetto non disponibile per l’assegnazione.");
    await db.query(
      `INSERT INTO public.forgia_organization_member(organization_id,person_id,is_admin) VALUES($1,$2,$3)
      ON CONFLICT(organization_id,person_id) DO UPDATE SET is_admin=EXCLUDED.is_admin`,
      [companyId, personId, input.companyAdmin],
    );
    if (input.companyAdmin !== current.assignments.companyAdmin)
      await auditInstallation(
        db,
        actorId,
        input.companyAdmin ? "company.admin.granted" : "company.admin.revoked",
        `${companyId}:${personId}`,
      );
    await db.query("DELETE FROM forgia_client_manager WHERE person_id=$1", [
      personId,
    ]);
    await db.query(
      "INSERT INTO forgia_client_manager(client_id,person_id) SELECT unnest($1::uuid[]),$2",
      [input.clientIds, personId],
    );
    await db.query(
      "DELETE FROM forgia_project_person WHERE person_id=$1 AND NOT(project_id=ANY($2::uuid[]))",
      [personId, allProjectIds],
    );
    await db.query(
      "DELETE FROM forgia_project_exclusion WHERE person_id=$1 AND project_id=ANY($2::uuid[])",
      [personId, allProjectIds],
    );
    for (const projectId of allProjectIds)
      await db.query(
        `INSERT INTO forgia_project_person(project_id,person_id,direct,is_project_admin) VALUES($1,$2,true,$3)
      ON CONFLICT(project_id,person_id) DO UPDATE SET direct=true,is_project_admin=EXCLUDED.is_project_admin`,
        [projectId, personId, input.projectAdminIds.includes(projectId)],
      );
    const affectedProjects = [
      ...new Set([...previousProjects, ...allProjectIds]),
    ];
    await db.query(
      "UPDATE forgia_project SET revision=revision+1,access_revision=access_revision+1 WHERE id=ANY($1::uuid[])",
      [affectedProjects],
    );
    await db.query(
      "UPDATE forgia_client SET access_revision=access_revision+1 WHERE id=ANY($1::uuid[])",
      [[...new Set([...current.assignments.clientIds, ...input.clientIds])]],
    );
    await db.query(
      "INSERT INTO forgia_global_access_state(person_id,revision) VALUES($1,1) ON CONFLICT(person_id) DO UPDATE SET revision=forgia_global_access_state.revision+1",
      [personId],
    );
    await db.query(
      "INSERT INTO forgia_audit(actor_id,action,target_id,details) VALUES($1,'person.roles.updated',$2,$3)",
      [
        actorId,
        personId,
        {
          before: current.assignments,
          after: { ...input, version: undefined },
        },
      ],
    );
    return { updated: true };
  });
}
