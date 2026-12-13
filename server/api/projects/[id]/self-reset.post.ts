import { projectSelfResetSchema } from "../../../../shared/schemas/projects";
import { resetProjectDenial } from "../../../domains/projects/access";
import { projectId } from "../../../domains/projects/http";
import { requireMember } from "../../../lib/identity";
import { body } from "../../../lib/security";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = await body(event, projectSelfResetSchema);
  const result = await resetProjectDenial(actor.id, projectId(event), input);
  setResponseStatus(event, 200);
  return result;
});
