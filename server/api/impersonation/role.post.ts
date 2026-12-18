import { z } from "zod";
import { rawSession } from "../../lib/identity";
import { body, fail } from "../../lib/security";
import { startRolePreview } from "../../domains/access/impersonation";

const schema = z.strictObject({
  scope: z.enum(["installation", "company", "client", "project"]),
  id: z.string().min(1).max(128),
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
  await startRolePreview({
    sessionId: actual.sessionId,
    actorId: actual.user.id,
    companyId: event.context.organization.id,
    companySchema: event.context.organization.schema_name,
    roleScope: input.scope,
    roleId: input.id,
  });
  return { active: true };
});
