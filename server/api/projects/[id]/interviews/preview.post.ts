import { requireInstallationAdmin } from "../../../../lib/identity";
import { body, limited } from "../../../../lib/security";
import { projectId } from "../../../../domains/projects/http";
import { previewInterview } from "../../../../domains/interviews/preview";
import { interviewTurnSchema } from "../../../../../shared/schemas/interviews";

export default defineEventHandler(async (event) => {
  const actor = await requireInstallationAdmin(event);
  const input = await body(event, interviewTurnSchema);
  await limited(
    `interview-preview:${event.context.organization?.id}:${actor.id}`,
    10,
  );
  return previewInterview(actor.id, projectId(event), input);
});
