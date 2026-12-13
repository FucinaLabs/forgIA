import { listCompanies } from "../domains/companies/service";
import { getRootDatabase } from "../lib/database";
import { getDatabase, getCompanyDatabase } from "../lib/database";
import { currentSession } from "../lib/identity";
import type { Identity } from "../../shared/types/identity";
import { readGlobalAccess } from "../domains/access/service";

export default defineEventHandler(async (event): Promise<Identity> => {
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
      instanceName: instance.name,
      user: null,
      capabilities: [],
    };
  const companies = session.preview
    ? (await listCompanies(session.user.id)).filter(
        (company) => company.id === event.context.company?.id,
      )
    : await listCompanies(session.user.id);
  if (!event.context.companyMember && companies.length) {
    const company = (
      await getRootDatabase().query(
        "SELECT id,schema_name FROM public.forgia_company WHERE id=$1",
        [companies[0]!.id],
      )
    ).rows[0];
    event.context.company = company;
    instance = (
      await getCompanyDatabase(company.id, company.schema_name).query(
        "SELECT name FROM forgia_instance WHERE id=1",
      )
    ).rows[0];
    const updated = await currentSession(event);
    if (updated) session.user = updated.user;
  }
  const { mfaVerified: _, ...user } = session.user;
  return {
    state: session.ready
      ? "authenticated"
      : user.twoFactorEnabled
        ? "reauthenticate"
        : "enroll",
    instanceName: instance.name,
    companyId: event.context.company?.id,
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
