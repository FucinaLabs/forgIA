import {
  profileAccessSchema,
  profileIdSchema,
} from "../../../../../shared/schemas/access";
import { requireAdmin } from "../../../../lib/identity";
import { body, fail } from "../../../../lib/security";
import { updateProfileAccess } from "../../../../domains/access/service";

export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  const id = profileIdSchema.safeParse(getRouterParam(event, "id"));
  if (!id.success) fail(400, "Ruolo non valido.");
  return updateProfileAccess(
    actor.id,
    id.data,
    await body(event, profileAccessSchema),
  );
});
