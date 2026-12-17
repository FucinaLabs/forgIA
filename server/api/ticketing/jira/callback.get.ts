import { currentSession } from "../../../lib/identity";
import { fail, limited } from "../../../lib/security";
import { finishJiraLogin } from "../../../domains/ticketing/jira-login";
import { assertGlobalCapability } from "../../../domains/access/service";
import { getDatabase } from "../../../lib/database";

export default defineEventHandler(async (event) => {
  const session = await currentSession(event);
  if (!session?.ready || !event.context.organizationMember || session.preview)
    fail(403, "Accedi con il tuo account e completa la verifica MFA.");
  await assertGlobalCapability(
    getDatabase(),
    session.user.id,
    "integrations.view",
  );
  await limited(`jira-callback:${session.user.id}`, 30);
  const query = getQuery(event);
  if (
    typeof query.state !== "string" ||
    !/^[a-f0-9]{64}$/.test(query.state) ||
    (query.code !== undefined &&
      (typeof query.code !== "string" || query.code.length > 8192))
  )
    fail(400, "Risposta OAuth Jira non valida.");
  await finishJiraLogin(
    session.user.id,
    session.sessionId,
    query.state,
    typeof query.code === "string" ? query.code : undefined,
  );
  return sendRedirect(event, "/integrations", 303);
});
