import { getOrganizationDatabase } from "../../lib/database";
import { fail } from "../../lib/security";
import { accessibleOrganizationRecords } from "../organizations/service";
import { readClient } from "../clients/service";
import { readProject } from "../projects/policy";
import { readGlobalAccess } from "../access/service";

/** Resolve only resources the actor can read; knowledge of a UUID never grants company access. */
export async function resolveResourceOrganization(
  actorId: string,
  kind: "client" | "project",
  id: string,
  currentOrganizationId?: string,
) {
  const companies = await accessibleOrganizationRecords(actorId);
  companies.sort(
    (a, b) =>
      Number(b.id === currentOrganizationId) -
      Number(a.id === currentOrganizationId),
  );
  for (const company of companies) {
    const db = await getOrganizationDatabase(
      company.id,
      company.schema_name,
      company.database_key,
    ).connect();
    try {
      const required = kind === "project" ? "projects.view" : "clients.view";
      if (
        !(await readGlobalAccess(actorId, db)).some(
          (item) => item.capabilityId === required && item.allowed,
        )
      )
        continue;
      if (kind === "project") await readProject(db, actorId, id);
      else await readClient(db, actorId, id);
      return { organizationId: company.id, companyId: company.id };
    } catch (error) {
      if (!(
        error &&
        typeof error === "object" &&
        "statusCode" in error &&
        error.statusCode === 404
      ))
        throw error;
    } finally {
      db.release();
    }
  }
  fail(404, "Navigazione non disponibile.");
}
