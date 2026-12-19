import { requireMember } from "../../../../lib/identity";
import { projectId } from "../../../../domains/projects/http";
import { getProjectImplementationSettings } from "../../../../domains/implementations/service";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  return getProjectImplementationSettings(actor.id, projectId(event));
});
