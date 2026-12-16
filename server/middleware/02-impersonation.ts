import { activePreview } from "../domains/access/impersonation";
import { rawSession } from "../lib/identity";
import { getRootDatabase } from "../lib/database";
import { fail } from "../lib/security";
import { setDiagnosticOperation } from "../domains/audit/diagnostics";

export default defineEventHandler(async (event) => {
  if (
    !event.path.startsWith("/api/") ||
    ["GET", "HEAD", "OPTIONS"].includes(event.method)
  )
    return;
  if (
    event.path === "/api/impersonation/stop" ||
    event.path === "/api/auth/sign-out"
  )
    return;
  setDiagnosticOperation(event, { step: "middleware.impersonation" });
  const actual = await rawSession(event);
  if (!actual) return;
  const preview = await activePreview(actual.sessionId);
  if (!preview) return;
  if (preview.actorId !== actual.user.id || !actual.ready)
    fail(403, "Sessione di impersonazione non valida.");
  if (
    !event.context.organization ||
    event.context.organization.id !== preview.companyId
  )
    fail(403, "Torna al tuo account prima di cambiare organizzazione.");
  if (preview.mode === "role")
    fail(
      403,
      "L'anteprima del ruolo è in sola lettura. Esci dall'anteprima per modificare i dati.",
    );
  if (
    event.path.startsWith("/api/auth/") ||
    event.path.startsWith("/api/account/") ||
    event.path === "/api/ai" ||
    event.path.startsWith("/api/profile/") ||
    event.path.startsWith("/api/security/") ||
    event.path.startsWith("/api/companies") ||
    event.path.startsWith("/api/organizations") ||
    event.path.endsWith("/ai-exclusions") ||
    event.path === "/api/invitations/accept" ||
    event.path.startsWith("/api/setup") ||
    event.path.startsWith("/api/recovery") ||
    (event.path.startsWith("/api/admin/people/") &&
      event.path.endsWith("/recovery")) ||
    event.path.startsWith("/api/impersonation/")
  )
    fail(
      403,
      "Torna al tuo account per modificare la sicurezza o l'organizzazione.",
    );
  const method = event.method;
  const path = event.path.split("?", 1)[0]!;
  // Persist the original actor before allowing a real write. A process failure
  // leaves status 0 (attempted), never an untracked impersonated mutation.
  const action = await getRootDatabase().query<{ id: string }>(
    `INSERT INTO forgia_impersonation_action(actor_id,target_id,organization_id,method,path,status)
     VALUES($1,$2,$3,$4,$5,0) RETURNING id`,
    [preview.actorId, preview.targetId, preview.companyId, method, path],
  );
  event.node.res.once("finish", () => {
    void getRootDatabase()
      .query("UPDATE forgia_impersonation_action SET status=$2 WHERE id=$1", [
        action.rows[0]!.id,
        event.node.res.statusCode,
      ])
      .catch(() => {
        // Request outcome is already sent; the normal audit rows remain intact.
      });
  });
});
