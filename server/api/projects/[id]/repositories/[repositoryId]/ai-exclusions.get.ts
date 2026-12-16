import { requireMember } from "../../../../../lib/identity";
import { projectId } from "../../../../../domains/projects/http";
import { repositoryId } from "../../../../../domains/repositories/http";
import { getRepositoryExclusions } from "../../../../../domains/repositories/exclusions";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  return getRepositoryExclusions(
    actor.id,
    projectId(event),
    repositoryId(event),
  );
});
