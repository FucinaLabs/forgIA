import { projectProfileSchema } from "../../../../shared/schemas/projects";
import { updateProjectProfile } from "../../../domains/projects/access";
import { requireAdmin } from "../../../lib/identity";
import { body, fail } from "../../../lib/security";
export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  const id = getRouterParam(event, "id");
  if (!id || !/^[a-z][a-z0-9-]{0,63}$/.test(id)) fail(400, "Ruolo non valido.");
  return updateProjectProfile(
    actor.id,
    id,
    await body(event, projectProfileSchema),
  );
});
