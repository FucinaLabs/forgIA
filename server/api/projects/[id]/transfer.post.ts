import { projectTransferSchema } from "../../../../shared/schemas/projects";
import { transferProject } from "../../../domains/projects/commands";
import { projectId } from "../../../domains/projects/http";
import { requireMember } from "../../../lib/identity";
import { body } from "../../../lib/security";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = await body(event, projectTransferSchema);
  const result = await transferProject(actor.id, projectId(event), input);
  setResponseStatus(event, 200);
  return result;
});
