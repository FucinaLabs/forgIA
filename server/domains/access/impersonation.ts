import { getRootDatabase, transaction } from "../../lib/database";
import { auditInstallation, fail } from "../../lib/security";
import { randomUUID } from "node:crypto";
import { systemRoleCatalog } from "../../../shared/access/system-roles";

export interface ActivePreview {
  actorId: string;
  targetId: string;
  companyId: string;
  mode: "user" | "role";
  roleName?: string;
}

export async function activePreview(
  sessionId: string,
): Promise<ActivePreview | null> {
  // Session deletion can cascade the preview record. Sweep orphaned and expired
  // loginless people opportunistically, under the same lock as preview creation.
  if (Math.random() < 0.02) await cleanupRolePreviews().catch(() => undefined);
  const role = await getRootDatabase().query<
    ActivePreview & { active: boolean }
  >(
    `SELECT actor_id AS "actorId",synthetic_id AS "targetId",organization_id::text AS "companyId",
      'role' AS mode,role_name AS "roleName", expires_at>now() AS active
     FROM forgia_role_preview WHERE session_id=$1`,
    [sessionId],
  );
  if (role.rows[0]?.active) return role.rows[0];
  if (role.rows[0])
    await transaction(async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(50481501)");
      await removeRolePreview(db, sessionId);
    }, getRootDatabase());
  const result = await getRootDatabase().query<ActivePreview>(
    `
    SELECT actor_id AS "actorId",target_id AS "targetId",organization_id::text AS "companyId",'user' AS mode
    FROM forgia_impersonation_preview WHERE session_id=$1 AND expires_at>now()`,
    [sessionId],
  );
  return result.rows[0] ?? null;
}

export async function cleanupRolePreviews() {
  await transaction(async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(50481501)");
    const expired = await db.query<{ session_id: string }>(
      "SELECT session_id FROM public.forgia_role_preview WHERE expires_at<=now() LIMIT 100",
    );
    for (const row of expired.rows) await removeRolePreview(db, row.session_id);
    await db.query(
      `DELETE FROM public."user" u WHERE u.id IN (
         SELECT candidate.id FROM public."user" candidate
         WHERE candidate.id LIKE 'preview:%'
           AND NOT EXISTS (SELECT 1 FROM public.forgia_role_preview r WHERE r.synthetic_id=candidate.id)
         LIMIT 100)`,
    );
  }, getRootDatabase());
}

async function removeRolePreview(
  db: import("pg").PoolClient,
  sessionId: string,
) {
  const previous = await db.query<{ synthetic_id: string }>(
    "DELETE FROM public.forgia_role_preview WHERE session_id=$1 RETURNING synthetic_id",
    [sessionId],
  );
  if (previous.rows[0])
    await db.query('DELETE FROM public."user" WHERE id=$1', [
      previous.rows[0].synthetic_id,
    ]);
}

export async function startRolePreview(input: {
  sessionId: string;
  actorId: string;
  companyId: string;
  companySchema: string;
  roleScope: "installation" | "company" | "client" | "project";
  roleId: string;
}) {
  if (!/^organization_[a-z0-9_]+$/.test(input.companySchema))
    fail(400, "Organizzazione non valida.");
  return transaction(async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(50481501)");
    const actor = (
      await db.query<{ isAdmin: boolean; isInstallationAdmin: boolean }>(
        `SELECT (u."isAdmin" OR m.is_admin) AS "isAdmin",u."isAdmin" AS "isInstallationAdmin"
       FROM public."user" u LEFT JOIN public.forgia_organization_member m ON m.person_id=u.id AND m.organization_id=$2
       WHERE u.id=$1`,
        [input.actorId, input.companyId],
      )
    ).rows[0];
    if (!actor?.isAdmin)
      fail(
        403,
        "Questa operazione richiede un amministratore dell’organizzazione.",
      );
    if (
      !(
        await db.query(
          `SELECT 1 FROM public.session WHERE id=$1 AND "userId"=$2 AND "mfaVerified" AND "expiresAt">now()`,
          [input.sessionId, input.actorId],
        )
      ).rowCount
    )
      fail(403, "Sessione non verificata.");
    if (
      input.roleId === "system-installation-admin" &&
      !actor.isInstallationAdmin
    )
      fail(403, "Questa operazione richiede un amministratore di ForgIA.");
    await db.query(`SET LOCAL search_path TO "${input.companySchema}",public`);
    const system = systemRoleCatalog.find(
      (item) => item.id === input.roleId && item.scope === input.roleScope,
    );
    const ordinary =
      !system &&
      input.roleScope !== "installation" &&
      input.roleScope !== "client"
        ? (
            await db.query<{ name: string }>(
              `SELECT name FROM ${input.roleScope === "company" ? "forgia_global_profile" : "forgia_project_profile"} WHERE id=$1`,
              [input.roleId],
            )
          ).rows[0]
        : undefined;
    if (!system && !ordinary) fail(404, "Ruolo non trovato.");
    const roleName = system?.name ?? ordinary!.name;
    await removeRolePreview(db, input.sessionId);
    await db.query(
      "DELETE FROM public.forgia_impersonation_preview WHERE session_id=$1",
      [input.sessionId],
    );
    const syntheticId = `preview:${randomUUID()}`;
    await db.query(
      `INSERT INTO public."user"(id,name,email,"emailVerified","twoFactorEnabled","isAdmin")
       VALUES($1,$2,$3,true,true,$4)`,
      [
        syntheticId,
        roleName,
        `${syntheticId.slice(8)}@preview.forgia.invalid`,
        input.roleId === "system-installation-admin",
      ],
    );
    await db.query(
      `INSERT INTO public.forgia_organization_member(organization_id,person_id,is_admin) VALUES($1,$2,$3)
       ON CONFLICT(organization_id,person_id) DO UPDATE SET is_admin=EXCLUDED.is_admin`,
      [input.companyId, syntheticId, input.roleId === "system-company-admin"],
    );
    await db.query(
      "DELETE FROM public.forgia_organization_member WHERE person_id=$1 AND organization_id<>$2",
      [syntheticId, input.companyId],
    );
    if (ordinary && input.roleScope === "company")
      await db.query(
        "INSERT INTO forgia_global_person_profile(person_id,profile_id) VALUES($1,$2)",
        [syntheticId, input.roleId],
      );
    if (input.roleId === "system-client-manager") {
      await db.query(
        `INSERT INTO forgia_client_manager(client_id,person_id)
         SELECT id,$1 FROM forgia_client WHERE deleted_at IS NULL`,
        [syntheticId],
      );
    } else if (
      input.roleId !== "system-installation-admin" &&
      input.roleId !== "system-company-admin"
    ) {
      await db.query(
        `INSERT INTO forgia_project_person(project_id,person_id,direct,is_project_admin)
         SELECT id,$1,true,$2 FROM forgia_project WHERE deleted_at IS NULL`,
        [syntheticId, input.roleId === "system-project-admin"],
      );
      if (ordinary && input.roleScope === "project")
        await db.query(
          `INSERT INTO forgia_project_person_profile(project_id,person_id,profile_id)
           SELECT id,$1,$2 FROM forgia_project WHERE deleted_at IS NULL`,
          [syntheticId, input.roleId],
        );
    }
    await db.query(
      `INSERT INTO public.forgia_role_preview(session_id,actor_id,synthetic_id,organization_id,role_scope,role_id,role_name,expires_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,now()+interval '30 minutes')`,
      [
        input.sessionId,
        input.actorId,
        syntheticId,
        input.companyId,
        input.roleScope,
        input.roleId,
        roleName,
      ],
    );
    await auditInstallation(
      db,
      input.actorId,
      "impersonation.role.started",
      input.roleId,
    );
  }, getRootDatabase());
}

export async function startPreview(input: {
  sessionId: string;
  actorId: string;
  targetId: string;
  companyId: string;
}) {
  return transaction(async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(50481501)");
    const actor = (
      await db.query<{ isAdmin: boolean; isInstallationAdmin: boolean }>(
        `SELECT "isAdmin","isInstallationAdmin" FROM "user" WHERE id=$1 AND id NOT LIKE 'preview:%'`,
        [input.actorId],
      )
    ).rows[0];
    if (!actor?.isAdmin)
      fail(
        403,
        "Questa operazione richiede un amministratore dell’organizzazione.",
      );
    const target = (
      await db.query<{
        id: string;
        isInstallationAdmin: boolean;
        twoFactorEnabled: boolean;
      }>(
        `SELECT id,"isInstallationAdmin","twoFactorEnabled" FROM "user" WHERE id=$1 AND id NOT LIKE 'preview:%'`,
        [input.targetId],
      )
    ).rows[0];
    if (!target) fail(404, "Utente non disponibile in questa organizzazione.");
    if (!target.twoFactorEnabled)
      fail(
        409,
        "L'utente deve completare la configurazione MFA prima dell'impersonazione.",
      );
    if (target.isInstallationAdmin && !actor.isInstallationAdmin)
      fail(
        403,
        "Solo un amministratore di ForgIA può verificare questo account.",
      );
    if (input.actorId === input.targetId)
      fail(400, "Seleziona un altro utente.");
    if (input.targetId.startsWith("preview:"))
      fail(404, "Utente non disponibile in questa organizzazione.");
    const session = await db.query(
      `SELECT 1 FROM public.session WHERE id=$1 AND "userId"=$2 AND "mfaVerified" AND "expiresAt">now()`,
      [input.sessionId, input.actorId],
    );
    if (!session.rowCount) fail(403, "Sessione non verificata.");
    await db.query(
      `INSERT INTO public.forgia_impersonation_preview(session_id,actor_id,target_id,organization_id,expires_at)
      VALUES($1,$2,$3,$4,now()+interval '30 minutes')
      ON CONFLICT(session_id) DO UPDATE SET target_id=EXCLUDED.target_id,organization_id=EXCLUDED.organization_id,expires_at=EXCLUDED.expires_at`,
      [input.sessionId, input.actorId, input.targetId, input.companyId],
    );
    await removeRolePreview(db, input.sessionId);
    await auditInstallation(
      db,
      input.actorId,
      "impersonation.started",
      input.targetId,
    );
  });
}

export async function stopPreview(sessionId: string, actorId: string) {
  await transaction(async (db) => {
    const role = await db.query<{ role_id: string }>(
      "SELECT role_id FROM public.forgia_role_preview WHERE session_id=$1 AND actor_id=$2",
      [sessionId, actorId],
    );
    if (role.rows[0]) {
      await removeRolePreview(db, sessionId);
      await auditInstallation(
        db,
        actorId,
        "impersonation.role.stopped",
        role.rows[0].role_id,
      );
    }
    const removed = await db.query<{ target_id: string }>(
      `DELETE FROM public.forgia_impersonation_preview WHERE session_id=$1 AND actor_id=$2 RETURNING target_id`,
      [sessionId, actorId],
    );
    if (removed.rows[0])
      await auditInstallation(
        db,
        actorId,
        "impersonation.stopped",
        removed.rows[0].target_id,
      );
  }, getRootDatabase());
}
