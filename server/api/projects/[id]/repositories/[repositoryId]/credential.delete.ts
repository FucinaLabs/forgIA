import { requireMember } from "../../../../../lib/identity";
import { body, limited } from "../../../../../lib/security";
import { projectId } from "../../../../../domains/projects/http";
import { repositoryId } from "../../../../../domains/repositories/http";
import { removeRepositoryCredential } from "../../../../../domains/repositories/service";
import { repositoryDeleteSchema } from "../../../../../../shared/schemas/repositories";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = await body(event, repositoryDeleteSchema);
  await limited(`git:${event.context.organization?.id}:${actor.id}`, 30);
  return removeRepositoryCredential(
    actor.id,
    projectId(event),
    repositoryId(event),
    input.revision,
  );
});
