import { z } from "zod";
import { getRoleAssignments } from "../../../../domains/access/assignments";
import { requireAdmin } from "../../../../lib/identity";
import { fail } from "../../../../lib/security";
export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  const id = z.uuid().safeParse(getRouterParam(event, "id"));
  if (!id.success || !event.context.company?.id)
    fail(400, "Persona o azienda non valida.");
  return getRoleAssignments(actor.id, event.context.company.id, id.data);
});
