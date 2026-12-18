import { randomUUID } from "node:crypto";
import type { H3Event } from "h3";
import {
  getRootDatabase,
  getOrganizationDatabase,
  transaction,
} from "../../lib/database";
import { requireInstallationAdmin } from "../../lib/identity";
import { auditInstallation, fail } from "../../lib/security";
import { companyName, initializeOrganization } from "./schema";

import { setDiagnosticOperation } from "../audit/diagnostics";

export async function accessibleOrganizationRecords(personId: string) {
  const rows = (
    await getRootDatabase().query<{ id: string; schema_name: string }>(
      `
    SELECT c.id,c.schema_name FROM public.forgia_organization c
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
  return Promise.all(
    rows.map(async (c) => ({
      id: c.id,
      name: await companyName(c.schema_name),
      ...(
        await getOrganizationDatabase(c.id, c.schema_name).query(
          'SELECT (has_photo OR content IS NOT NULL) AS "hasPhoto", revision FROM forgia_organization_photo WHERE id=1',
        )
      ).rows[0],
    })),
  );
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
    const id = randomUUID(),
      schema = `organization_${id.replaceAll("-", "")}`;
    await client.query(
      "INSERT INTO public.forgia_organization(id,schema_name) VALUES($1,$2)",
      [id, schema],
    );
    await initializeOrganization(client, id, schema, name, description);
    await auditInstallation(client, actor.id, "company.created", id);
    return { id };
  });
}
