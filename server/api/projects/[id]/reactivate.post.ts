import { projectRevisionSchema } from "../../../../shared/schemas/projects";
import { changeProjectState } from "../../../domains/projects/commands";
import { projectId } from "../../../domains/projects/http";
import { requireMember } from "../../../lib/identity";
import { body } from "../../../lib/security";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = await body(event, projectRevisionSchema);
  return changeProjectState(
    actor.id,
    projectId(event),
    "reactivate",
    input.revision,
  );
});
