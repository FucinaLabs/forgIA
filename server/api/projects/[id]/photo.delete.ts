import { projectFieldsSchema } from "../../../../shared/schemas/projects";
import { requireMember } from "../../../lib/identity";
import { checkOrigin, limited, body } from "../../../lib/security";
import { z } from "zod";
import { writeProjectPhoto } from "../../../domains/projects/photo";
import { projectId } from "../../../domains/projects/http";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const id = projectId(event);
  checkOrigin(event);
  const input = await body(
    event,
    z.strictObject({
      fields: projectFieldsSchema.optional(),
      revision: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    }),
  );
  await limited(
    `projects-photo:${event.context.organization?.id}:${actor.id}`,
    20,
  );
  return writeProjectPhoto(actor.id, id, input.revision, null, input.fields);
});
