import { requireMember } from "../../../../lib/identity";
import { body, limited } from "../../../../lib/security";
import { projectId } from "../../../../domains/projects/http";
import { updateProjectImplementationSettings } from "../../../../domains/implementations/service";
import { implementationProjectSettingsSchema } from "../../../../../shared/schemas/implementations";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = await body(
    event,
    implementationProjectSettingsSchema,
    16 * 1024,
  );
  await limited(
    `impl-settings:${event.context.organization?.id}:${actor.id}`,
    20,
  );
  return updateProjectImplementationSettings(actor.id, projectId(event), input);
});
