import { rawSession } from "../lib/identity";
import { z } from "zod";
import { getRootDatabase } from "../lib/database";
import { defaultOrganizationId } from "../domains/organizations/schema";
import { fail } from "../lib/security";
import { setDiagnosticOperation } from "../domains/audit/diagnostics";

export default defineEventHandler(async (event) => {
  // Authentication, bootstrap and installation management never depend on the selected company.
  const pathname = event.path.split("?", 1)[0] || "/";
  if (
    pathname.startsWith("/api/auth/") ||
    pathname === "/api/companies" ||
    pathname.startsWith("/api/companies/") ||
    pathname === "/api/organizations" ||
    pathname.startsWith("/api/organizations/") ||
    pathname === "/api/setup" ||
    pathname.startsWith("/api/setup/") ||
    pathname === "/api/health"
  )
    return;
  setDiagnosticOperation(event, { step: "middleware.organization" });
  const id =
    getHeader(event, "x-forgia-organization") ||
    getHeader(event, "x-forgia-company") ||
    getCookie(event, "forgia-organization") ||
    getCookie(event, "forgia-company") ||
    defaultOrganizationId;
  if (!z.uuid().safeParse(id).success) fail(400, "Organizzazione non valida.");
  setDiagnosticOperation(event, { requestedOrganizationId: id });
  let company = (
    await getRootDatabase().query<{
      id: string;
      schema_name: string;
      database_key: string;
      available: boolean;
    }>(
      "SELECT o.id,o.schema_name,o.database_key,s.id IS NOT NULL AS available FROM public.forgia_organization o LEFT JOIN public.forgia_serving_organization s ON s.id=o.id WHERE o.id=$1",
      [id],
    )
  ).rows[0];
  if (!company) fail(404, "Organizzazione non disponibile.");
  if (
    !company.available &&
    (pathname === "/api/identity" || !pathname.startsWith("/api/")) &&
    !getHeader(event, "x-forgia-organization") &&
    !getHeader(event, "x-forgia-company")
  ) {
    const session = await rawSession(event);
    if (!session) return;
    company = (
      await getRootDatabase().query(
        'SELECT s.id,s.schema_name,s.database_key,true AS available FROM public.forgia_serving_organization s WHERE EXISTS (SELECT 1 FROM public."user" WHERE id=$1 AND "isAdmin") OR EXISTS(SELECT 1 FROM public.forgia_organization_member m WHERE m.person_id=$1 AND m.organization_id=s.id) ORDER BY s.created_at,s.id LIMIT 1',
        [session.user.id],
      )
    ).rows[0];
  }
  if (!company?.available) fail(503, "Organizzazione non disponibile.");
  event.context.organization = company;
});
