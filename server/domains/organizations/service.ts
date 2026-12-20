import { randomUUID } from "node:crypto";
import type { H3Event } from "h3";
import { getRootDatabase, transaction } from "../../lib/database";
import { requireInstallationAdmin } from "../../lib/identity";
import { auditInstallation, fail } from "../../lib/security";
import { loginVerifier } from "../../lib/tenant-login";
import { getConfig } from "../../lib/config";

import { setDiagnosticOperation } from "../audit/diagnostics";

export async function accessibleOrganizationRecords(personId: string) {
  const rows = (
    await getRootDatabase().query<{
      id: string;
      schema_name: string;
      database_key: string;
      name: string;
      hasPhoto: boolean;
      revision: number;
    }>(
      `
    SELECT c.id,c.schema_name,c.database_key,c.display_name AS name,c.has_photo AS "hasPhoto",c.photo_revision AS revision FROM public.forgia_serving_organization c
    WHERE EXISTS (SELECT 1 FROM public."user" u WHERE u.id=$1 AND u."isAdmin")
       OR EXISTS (SELECT 1 FROM public.forgia_organization_member m WHERE m.organization_id=c.id AND m.person_id=$1)
    ORDER BY c.created_at,c.id`,
      [personId],
    )
  ).rows;
  return rows;
}
export async function listOrganizations(personId: string) {
  const rows = await accessibleOrganizationRecords(personId);
  return rows.map(({ id, name, hasPhoto, revision }) => ({
    id,
    name,
    hasPhoto,
    revision,
  }));
}
export async function installationCommand<T>(
  event: H3Event,
  work: Parameters<typeof transaction<T>>[0],
) {
  const actor = await requireInstallationAdmin(event);
  return transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(50481501)");
    if (
      !(
        await client.query('SELECT "isAdmin" FROM public."user" WHERE id=$1', [
          actor.id,
        ])
      ).rows[0]?.isAdmin
    )
      fail(403, "Permesso amministrativo revocato.");
    return work(client);
  }, getRootDatabase());
}
export async function createOrganization(
  event: H3Event,
  name: string,
  description = "",
) {
  setDiagnosticOperation(event, {
    area: "organizations",
    name: "organizations.create",
    step: "initialize-schema",
  });
  const actor = await requireInstallationAdmin(event);
  return installationCommand(event, async (client) => {
    const id = randomUUID();
    const secret = decodeURIComponent(
      new URL(getConfig().databaseUrl).password,
    );
    await client.query("SELECT public.forgia_provision($1,$2,$3,$4,$5)", [
      id,
      name,
      description,
      loginVerifier(id, secret),
      actor.id,
    ]);
    await auditInstallation(client, actor.id, "company.created", id);
    return { id };
  });
}
