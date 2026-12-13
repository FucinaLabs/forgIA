import { z } from "zod";
import { personAccessSchema } from "../../../../../shared/schemas/access";
import { requireAdmin } from "../../../../lib/identity";
import { body, fail } from "../../../../lib/security";
import { updatePersonAccess } from "../../../../domains/access/service";

export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  const id = z.uuid().safeParse(getRouterParam(event, "id"));
  if (!id.success) fail(400, "Persona non valida.");
  return updatePersonAccess(
    actor.id,
    id.data,
    await body(event, personAccessSchema),
  );
});
