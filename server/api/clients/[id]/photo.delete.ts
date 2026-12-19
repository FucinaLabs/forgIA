import { requireMember } from "../../../lib/identity";
import { body, limited } from "../../../lib/security";
import { clientRevisionSchema } from "../../../../shared/schemas/clients";
import { clientId } from "../../../domains/clients/http";
import { writeClientPhoto } from "../../../domains/clients/service";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  await limited(
    `client-photo:${event.context.organization?.id}:${actor.id}`,
    20,
  );
  const input = await body(event, clientRevisionSchema);
  return writeClientPhoto(actor.id, clientId(event), input.revision, null);
});
