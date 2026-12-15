import { requireMember } from "../../../../../lib/identity";
import { body, limited } from "../../../../../lib/security";
import { projectId } from "../../../../../domains/projects/http";
import { repositoryId } from "../../../../../domains/repositories/http";
import { synchronizeRepository } from "../../../../../domains/repositories/service";
import { repositorySyncSchema } from "../../../../../../shared/schemas/repositories";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = await body(event, repositorySyncSchema);
  await limited(`git-sync:${event.context.organization?.id}:${actor.id}`, 30);
  return synchronizeRepository(
    actor.id,
    projectId(event),
    repositoryId(event),
    input,
  );
});
