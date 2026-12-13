import { getCompanyDatabase } from "../../lib/database";
import { fail } from "../../lib/security";
import { accessibleCompanyRecords } from "../companies/service";
import { readClient } from "../clients/service";
import { readProject } from "../projects/policy";
import { readGlobalAccess } from "../access/service";

/** Resolve only resources the actor can read; knowledge of a UUID never grants company access. */
export async function resolveResourceCompany(
  actorId: string,
  kind: "client" | "project",
  id: string,
  currentCompanyId?: string,
) {
  const companies = await accessibleCompanyRecords(actorId);
  companies.sort(
    (a, b) =>
      Number(b.id === currentCompanyId) - Number(a.id === currentCompanyId),
  );
  for (const company of companies) {
    const db = await getCompanyDatabase(
      company.id,
      company.schema_name,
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
      return { companyId: company.id };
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
