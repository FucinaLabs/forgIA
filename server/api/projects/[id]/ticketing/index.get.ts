import { requireMember } from "../../../../lib/identity";
import { projectId } from "../../../../domains/projects/http";
import { connections } from "../../../../domains/ticketing/service";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  return connections(actor.id, projectId(event));
});
