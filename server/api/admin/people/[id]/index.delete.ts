import { z } from "zod";
import { requireAdmin } from "../../../../lib/identity";
import { body, fail } from "../../../../lib/security";
import { removePerson } from "../../../../domains/access/remove-person";
export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  const id = z.uuid().safeParse(getRouterParam(event, "id"));
  if (!id.success || !event.context.organization?.id)
    fail(400, "Persona o organizzazione non valida.");
  const input = await body(
    event,
    z.object({ scope: z.enum(["company", "installation"]) }).strict(),
  );
  return removePerson(
    actor.id,
    event.context.organization.id,
    id.data,
    input.scope,
  );
});
