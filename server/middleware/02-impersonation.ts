import { activePreview } from "../domains/access/impersonation";
import { rawSession } from "../lib/identity";
import { getRootDatabase } from "../lib/database";
import { fail } from "../lib/security";
import { setDiagnosticOperation } from "../domains/audit/diagnostics";

export default defineEventHandler(async (event) => {
  const rawPath = event.path.split("?", 1)[0] || "/";
  let decodedPath = rawPath;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    fail(400, "Percorso non valido.");
  }
  const path = decodedPath.replace(/\/+/g, "/").replace(/\/+$/, "") || "/";
  if (!path.startsWith("/api/")) return;
  const isAiRead = path === "/api/ai" || path.startsWith("/api/ai/");
  if (["GET", "HEAD", "OPTIONS"].includes(event.method) && !isAiRead) return;
  if (path === "/api/impersonation/stop" || path === "/api/auth/sign-out")
    return;
  setDiagnosticOperation(event, { step: "middleware.impersonation" });
  const actual = await rawSession(event);
  if (!actual) return;
  const preview = await activePreview(actual.sessionId);
  if (!preview) return;
  if (
    preview.actorId !== actual.user.id ||
    !actual.ready ||
    !actual.user.isAdmin
  )
    fail(403, "Sessione di impersonazione non valida.");
  if (isAiRead && ["GET", "HEAD", "OPTIONS"].includes(event.method))
    fail(
      403,
      "Torna al tuo account per consultare o modificare l’AI personale.",
    );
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
    path.startsWith("/api/auth/") ||
    path.startsWith("/api/account/") ||
    isAiRead ||
    path === "/api/gateway" ||
    path.startsWith("/api/profile/") ||
    path.startsWith("/api/security/") ||
    path.startsWith("/api/companies") ||
    path.startsWith("/api/organizations") ||
    path.endsWith("/ai-exclusions") ||
    path === "/api/invitations" ||
    path.startsWith("/api/invitations/") ||
    path === "/api/ticketing/systems" ||
    path.startsWith("/api/ticketing/systems/") ||
    path.startsWith("/api/setup") ||
    path.startsWith("/api/recovery") ||
    path === "/api/admin/smtp" ||
    path.startsWith("/api/admin/smtp/") ||
    path === "/api/admin/settings" ||
    path.startsWith("/api/admin/settings/") ||
    (path.startsWith("/api/admin/people/") &&
      (event.method === "DELETE" ||
        path.endsWith("/roles") ||
        path.endsWith("/admin") ||
        path.endsWith("/recovery"))) ||
    path.startsWith("/api/impersonation/")
  )
    fail(
      403,
      "Torna al tuo account per modificare la sicurezza o l'organizzazione.",
    );
  const method = event.method;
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
