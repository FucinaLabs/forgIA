import { requireMember } from "../../../../../lib/identity";
import { body } from "../../../../../lib/security";
import { projectId } from "../../../../../domains/projects/http";
import { repositoryId } from "../../../../../domains/repositories/http";
import { updateRepositoryExclusions } from "../../../../../domains/repositories/exclusions";
import { aiExclusionUpdateSchema } from "../../../../../../shared/schemas/ai-exclusions";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  return updateRepositoryExclusions(
    actor.id,
    projectId(event),
    repositoryId(event),
    await body(event, aiExclusionUpdateSchema),
  );
});
