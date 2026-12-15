import { assertGlobalCapability } from "../domains/access/service";
import { getDatabase } from "../lib/database";
import { requireMember } from "../lib/identity";
import { setDiagnosticOperation } from "../domains/audit/diagnostics";

export default defineEventHandler(async (event) => {
  if (event.method === "OPTIONS") return;
  const path = event.path.split("?", 1)[0]!;
  const capability =
    path === "/api/clients" || path.startsWith("/api/clients/")
      ? "clients.view"
      : path === "/api/projects" || path.startsWith("/api/projects/")
        ? "projects.view"
        : path === "/api/ticketing/systems" ||
            path.startsWith("/api/ticketing/systems/")
          ? "integrations.view"
          : null;
  if (!capability) return;
  setDiagnosticOperation(event, { step: "middleware.section-visibility" });
  const actor = await requireMember(event);
  await assertGlobalCapability(getDatabase(), actor.id, capability);
  event.context.sectionAuthorization = { actorId: actor.id, capability };
});
