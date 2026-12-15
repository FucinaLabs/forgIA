import { z } from "zod";
import { rawSession } from "../../lib/identity";
import { body, fail } from "../../lib/security";
import { startPreview } from "../../domains/access/impersonation";

const schema = z.strictObject({
  targetId: z.string().min(1).max(128),
});

export default defineEventHandler(async (event) => {
  const actual = await rawSession(event);
  if (!actual) fail(401, "Accedi per continuare.");
  if (!actual.ready) fail(403, "Completa la verifica MFA prima di continuare.");
  if (
    !event.context.organization ||
    !event.context.organizationMember ||
    !actual.user.isAdmin
  )
    fail(
      403,
      "Questa operazione richiede un amministratore dell’organizzazione.",
    );
  const input = await body(event, schema);
  await startPreview({
    sessionId: actual.sessionId,
    actorId: actual.user.id,
    targetId: input.targetId,
    companyId: event.context.organization.id,
  });
  return { active: true };
});
