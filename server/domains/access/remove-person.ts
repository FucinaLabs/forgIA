import type pg from "pg";
import { getRootDatabase, transaction } from "../../lib/database";
import { auditInstallation, fail } from "../../lib/security";

async function clearOrganization(
  db: pg.PoolClient,
  schema: string,
  companyId: string,
  personId: string,
  email: string,
) {
  if (!/^organization_[a-z0-9_]+$/.test(schema))
    throw new Error("Invalid company schema");
  await db.query(`SET LOCAL search_path TO "${schema}"`);
  await db.query(
    `UPDATE forgia_project SET revision=revision+1, access_revision=access_revision+1
    WHERE id IN (SELECT project_id FROM forgia_project_person WHERE person_id=$1)`,
    [personId],
  );
  await db.query(
    `UPDATE forgia_client SET access_revision=access_revision+1
    WHERE id IN (SELECT client_id FROM forgia_client_manager WHERE person_id=$1)`,
    [personId],
  );
  for (const table of [
    "forgia_client_manager",
    "forgia_client_person_capability",
    "forgia_project_person_capability",
    "forgia_project_person_profile",
    "forgia_project_exclusion",
    "forgia_project_person",
    "forgia_global_person_capability",
    "forgia_global_person_profile",
    "forgia_global_access_state",
    "forgia_ticketing_credential",
  ]) {
    await db.query(`DELETE FROM ${table} WHERE person_id=$1`, [personId]);
  }
  await db.query("DELETE FROM forgia_jira_oauth_login WHERE owner_id=$1", [
    personId,
  ]);
  await db.query("DELETE FROM forgia_user_favorite WHERE user_id=$1", [
    personId,
  ]);
  await db.query(
    "UPDATE forgia_organization_knowledge SET created_by=NULL WHERE created_by=$1",
    [personId],
  );
  await db.query(
    "UPDATE forgia_organization_knowledge SET updated_by=NULL WHERE updated_by=$1",
    [personId],
  );
  await db.query(
    "UPDATE forgia_project_knowledge SET created_by=NULL WHERE created_by=$1",
    [personId],
  );
  await db.query(
    "UPDATE forgia_project_knowledge SET updated_by=NULL WHERE updated_by=$1",
    [personId],
  );
  await db.query("DELETE FROM forgia_ai_login WHERE owner_id=$1", [personId]);
  await db.query("DELETE FROM forgia_ai_connection WHERE owner_id=$1", [
    personId,
  ]);
  await db.query(
    "UPDATE forgia_invitation SET revoked_at=now() WHERE email=$1 AND accepted_at IS NULL AND revoked_at IS NULL",
    [email],
  );
  await db.query(
    "DELETE FROM public.forgia_organization_member WHERE organization_id=$1 AND person_id=$2",
    [companyId, personId],
  );
}

async function removalTargets(
  db: pg.PoolClient,
  scope: "company" | "installation",
  companyId: string,
) {
  const rows = (
    await db.query<{ id: string; schema_name: string; available: boolean }>(
      "SELECT o.id,o.schema_name,s.id IS NOT NULL AS available FROM public.forgia_organization o LEFT JOIN public.forgia_serving_organization s ON s.id=o.id WHERE ($1::uuid IS NULL OR o.id=$1) ORDER BY o.id",
      [scope === "company" ? companyId : null],
    )
  ).rows;
  if (!rows.length || rows.some((row) => !row.available))
    fail(503, "Organizzazione non disponibile.");
  return rows;
}

export async function removePerson(
  actorId: string,
  companyId: string,
  personId: string,
  scope: "company" | "installation",
) {
  return transaction(async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(50481501)");
    const actor = (
      await db.query<{ global: boolean; member: boolean }>(
        `SELECT u."isAdmin" AS global, coalesce(m.is_admin,false) AS member FROM public."user" u LEFT JOIN public.forgia_organization_member m ON m.person_id=u.id AND m.organization_id=$2 WHERE u.id=$1`,
        [actorId, companyId],
      )
    ).rows[0];
    if (!actor || (!actor.global && !actor.member))
      fail(403, "Permesso amministrativo revocato.");
    if (scope === "installation" && !actor.global)
      fail(403, "Solo un amministratore di ForgIA può eliminare l’account.");
    if (actorId === personId) fail(400, "Non puoi rimuovere il tuo account.");
    const target = (
      await db.query<{ email: string; global: boolean; member: boolean }>(
        `SELECT u.email,u."isAdmin" AS global, m.person_id IS NOT NULL AS member FROM public."user" u LEFT JOIN public.forgia_organization_member m ON m.person_id=u.id AND m.organization_id=$2 WHERE u.id=$1 AND u.id NOT LIKE 'preview:%' FOR UPDATE OF u`,
        [personId, companyId],
      )
    ).rows[0];
    if (!target || (!target.member && !target.global))
      fail(404, "Persona non trovata.");
    if (target.global && !actor.global)
      fail(403, "Solo un amministratore di ForgIA può gestire questo account.");
    if (target.global && scope === "company")
      fail(
        409,
        "Un amministratore di ForgIA accede a tutte le organizzazioni. Revoca prima la nomina globale.",
      );
    if (
      target.global &&
      !(
        await db.query(
          `SELECT 1 FROM public."user" WHERE "isAdmin" AND id<>$1 AND id NOT LIKE 'preview:%' LIMIT 1`,
          [personId],
        )
      ).rowCount
    )
      fail(409, "Deve rimanere almeno un amministratore di ForgIA.");
    const companies = await removalTargets(db, scope, companyId);
    for (const company of companies)
      await clearOrganization(
        db,
        company.schema_name,
        company.id,
        personId,
        target.email,
      );
    await db.query(
      scope === "company"
        ? "DELETE FROM public.forgia_impersonation_preview WHERE (target_id=$1 OR actor_id=$1) AND organization_id=$2"
        : "DELETE FROM public.forgia_impersonation_preview WHERE target_id=$1 OR actor_id=$1",
      scope === "company" ? [personId, companyId] : [personId],
    );
    const previews = (
      await db.query<{ synthetic_id: string }>(
        scope === "company"
          ? "DELETE FROM public.forgia_role_preview WHERE actor_id=$1 AND organization_id=$2 RETURNING synthetic_id"
          : "DELETE FROM public.forgia_role_preview WHERE actor_id=$1 RETURNING synthetic_id",
        scope === "company" ? [personId, companyId] : [personId],
      )
    ).rows;
    for (const preview of previews)
      await db.query('DELETE FROM public."user" WHERE id=$1', [
        preview.synthetic_id,
      ]);
    if (scope === "installation")
      await db.query('DELETE FROM public."user" WHERE id=$1', [personId]);
    await auditInstallation(
      db,
      actorId,
      scope === "company" ? "company.member.removed" : "person.deleted",
      scope === "company" ? `${companyId}:${personId}` : personId,
    );
    return { removed: true };
  }, getRootDatabase());
}
