import { listOrganizations } from "../domains/organizations/service";
import { getRootDatabase } from "../lib/database";
import { getDatabase, getOrganizationDatabase } from "../lib/database";
import { currentSession } from "../lib/identity";
import type { Identity } from "../../shared/types/identity";
import { readGlobalAccess } from "../domains/access/service";

export default defineEventHandler(async (event): Promise<Identity> => {
  if (!event.context.organization)
    return {
      state: "anonymous",
      instanceName: "ForgIA",
      user: null,
      capabilities: [],
    };
  let instance = (
    await getDatabase().query("SELECT name FROM forgia_instance WHERE id = 1")
  ).rows[0];
  if (!instance)
    return {
      state: "setup",
      instanceName: "ForgIA",
      user: null,
      capabilities: [],
    };
  const session = await currentSession(event);
  if (!session)
    return {
      state: "anonymous",
      instanceName: "ForgIA",
      user: null,
      capabilities: [],
    };
  const companies = session.preview
    ? (await listOrganizations(session.user.id)).filter(
        (company) => company.id === event.context.organization?.id,
      )
    : await listOrganizations(session.user.id);
  if (!event.context.organizationMember && companies.length) {
    const company = (
      await getRootDatabase().query(
        "SELECT id,schema_name,database_key FROM public.forgia_serving_organization WHERE id=$1",
        [companies[0]!.id],
      )
    ).rows[0];
    if (!company) throw createError({ statusCode: 503 });
    event.context.organization = company;
    instance = (
      await getOrganizationDatabase(
        company.id,
        company.schema_name,
        company.database_key,
      ).query("SELECT name FROM forgia_instance WHERE id=1")
    ).rows[0];
    const updated = await currentSession(event);
    if (updated) session.user = updated.user;
  }
  const organizationId = companies.length
    ? event.context.organization?.id
    : undefined;
  const { mfaVerified: _, ...user } = session.user;
  return {
    state: session.ready
      ? "authenticated"
      : user.twoFactorEnabled
        ? "reauthenticate"
        : "enroll",
    instanceName: companies.length ? instance.name : "ForgIA",
    organizationId,
    organizations: companies,
    companyId: organizationId,
    companies,
    user,
    preview: session.preview
      ? {
          actor: session.preview.actor,
          expiresInMinutes: 30,
          mode: session.preview.mode,
          roleName: session.preview.roleName,
        }
      : undefined,
    capabilities: session.ready
      ? (await readGlobalAccess(user.id))
          .filter((value) => value.allowed)
          .map((value) => value.capabilityId)
      : [],
  };
});
