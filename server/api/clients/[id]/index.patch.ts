import { clientUpdateSchema } from "../../../../shared/schemas/clients";
import { updateClient } from "../../../domains/clients/service";
import { clientId } from "../../../domains/clients/http";
import { requireMember } from "../../../lib/identity";
import { body } from "../../../lib/security";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = await body(event, clientUpdateSchema);
  return updateClient(actor.id, clientId(event), input);
});
