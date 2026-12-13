import { projectAccessSchema } from "../../../../../shared/schemas/projects";
import { updateProjectAccess } from "../../../../domains/projects/access";
import { projectId } from "../../../../domains/projects/http";
import { requireMember } from "../../../../lib/identity";
import { body, fail } from "../../../../lib/security";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const personId = getRouterParam(event, "personId");
  if (!personId || personId.length > 128) fail(400, "Persona non valida.");
  return updateProjectAccess(
    actor.id,
    projectId(event),
    personId,
    await body(event, projectAccessSchema),
  );
});
