import { requireMember } from "../../../../../lib/identity";
import { body, limited } from "../../../../../lib/security";
import { projectId } from "../../../../../domains/projects/http";
import { repositoryId } from "../../../../../domains/repositories/http";
import { saveRepository } from "../../../../../domains/repositories/service";
import { repositoryInputSchema } from "../../../../../../shared/schemas/repositories";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = await body(event, repositoryInputSchema);
  await limited(`git:${event.context.organization?.id}:${actor.id}`, 30);
  return saveRepository(actor.id, projectId(event), input, repositoryId(event));
});
