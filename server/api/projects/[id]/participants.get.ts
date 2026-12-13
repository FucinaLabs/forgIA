import { getProjectParticipants } from "../../../domains/projects/participants";
import { projectId } from "../../../domains/projects/http";
import { requireMember } from "../../../lib/identity";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  return getProjectParticipants(actor.id, projectId(event));
});
