import { requireMember } from "../../../lib/identity";
import { body } from "../../../lib/security";
import { clientRevisionSchema } from "../../../../shared/schemas/clients";
import { clientId } from "../../../domains/clients/http";
import { writeClientPhoto } from "../../../domains/clients/service";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = await body(event, clientRevisionSchema);
  return writeClientPhoto(actor.id, clientId(event), input.revision, null);
});
