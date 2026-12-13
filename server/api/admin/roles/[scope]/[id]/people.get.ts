import { z } from "zod";
import { profileIdSchema } from "../../../../../../shared/schemas/access";
import { requireAdmin } from "../../../../../lib/identity";
import { fail } from "../../../../../lib/security";
import { listRolePeople } from "../../../../../domains/access/roles";

export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  const scope = z
    .enum(["installation", "company", "client", "project"])
    .safeParse(getRouterParam(event, "scope"));
  const id = profileIdSchema.safeParse(getRouterParam(event, "id"));
  if (!scope.success || !id.success) fail(400, "Ruolo non valido.");
  return listRolePeople(actor.id, scope.data, id.data);
});
