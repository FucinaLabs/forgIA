import { getProjectAccess } from "../../../domains/projects/access";
import { projectId } from "../../../domains/projects/http";
import { requireMember } from "../../../lib/identity";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  return getProjectAccess(actor.id, projectId(event));
});
