import { z } from "zod";
import { getRoleAssignments } from "../../../../domains/access/assignments";
import { requireAdmin } from "../../../../lib/identity";
import { fail } from "../../../../lib/security";
export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  const id = z.uuid().safeParse(getRouterParam(event, "id"));
  if (!id.success || !event.context.organization?.id)
    fail(400, "Persona o organizzazione non valida.");
  return getRoleAssignments(actor.id, event.context.organization.id, id.data);
});
