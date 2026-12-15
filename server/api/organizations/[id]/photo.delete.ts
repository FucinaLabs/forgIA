import { requireMember } from "../../../lib/identity";
import { checkOrigin, limited, body } from "../../../lib/security";
import { z } from "zod";
import { writeOrganizationPhoto } from "../../../domains/organizations/photo";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  checkOrigin(event);
  const input = await body(
    event,
    z.strictObject({
      revision: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    }),
  );
  await limited(
    `companies-photo:${event.context.organization?.id}:${actor.id}`,
    20,
  );
  return writeOrganizationPhoto(event, input.revision, null);
});
