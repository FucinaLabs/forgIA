import { requireMember } from "../../../../lib/identity";
import { projectId } from "../../../../domains/projects/http";
import { listRepositories } from "../../../../domains/repositories/service";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  return listRepositories(actor.id, projectId(event));
});
