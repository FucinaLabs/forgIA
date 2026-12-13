import { requireMember } from "../../../lib/identity";
import { checkOrigin, limited, body } from "../../../lib/security";
import { z } from "zod";
import { writeCompanyPhoto } from "../../../domains/companies/photo";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  checkOrigin(event);
  const input = await body(
    event,
    z.strictObject({
      revision: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    }),
  );
  await limited(`companies-photo:${event.context.company?.id}:${actor.id}`, 20);
  return writeCompanyPhoto(event, input.revision, null);
});
