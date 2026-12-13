import { getProject } from "../../../domains/projects/queries";
import { projectId } from "../../../domains/projects/http";
import { requireMember } from "../../../lib/identity";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  return getProject(actor.id, projectId(event));
});
