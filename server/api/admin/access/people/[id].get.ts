import { z } from "zod";
import { requireAdmin } from "../../../../lib/identity";
import { fail } from "../../../../lib/security";
import { userAccessSummary } from "../../../../domains/access/summary";
export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  const id = z.uuid().safeParse(getRouterParam(event, "id"));
  if (!id.success) fail(400, "Persona non valida.");
  return userAccessSummary(actor.id, id.data);
});
