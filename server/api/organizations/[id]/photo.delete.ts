import { requireMember } from "../../../lib/identity";
import { checkOrigin, limited, body, fail } from "../../../lib/security";
import { z } from "zod";
import {
  writeOrganizationPhoto,
  profileSchema,
} from "../../../domains/organizations/photo";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  checkOrigin(event);
  const input = await body(
    event,
    z.strictObject({
      profile: profileSchema.optional(),
      revision: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    }),
  );
  const id = getRouterParam(event, "id");
  if (!z.uuid().safeParse(id).success) fail(400, "Organizzazione non valida.");
  await limited(`companies-photo:${id}:${actor.id}`, 20);
  return writeOrganizationPhoto(event, input.revision, null, input.profile);
});
