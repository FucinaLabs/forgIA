import { projectId } from "../../../../domains/projects/http";
import { listProjectKnowledge } from "../../../../domains/projects/knowledge";
import { requireMember } from "../../../../lib/identity";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  return listProjectKnowledge(actor.id, projectId(event));
});
