import { requireMember } from "../../../../lib/identity";
import { body, limited } from "../../../../lib/security";
import { projectId } from "../../../../domains/projects/http";
import { createInterview } from "../../../../domains/interviews/service";
import { interviewCreateSchema } from "../../../../../shared/schemas/saved-interviews";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = await body(event, interviewCreateSchema);
  await limited(
    `interview-create:${event.context.organization?.id}:${actor.id}`,
    20,
  );
  return createInterview(actor.id, projectId(event), input);
});
