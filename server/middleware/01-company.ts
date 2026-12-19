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
  const company = (
    await getRootDatabase().query<{ id: string; schema_name: string }>(
      "SELECT id,schema_name FROM public.forgia_organization WHERE id=$1",
      [id],
    )
  ).rows[0];
  if (!company) fail(404, "Organizzazione non disponibile.");
  event.context.organization = company;
});
