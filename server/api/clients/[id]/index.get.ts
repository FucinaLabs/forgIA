import { getClient } from "../../../domains/clients/service";
import { clientId } from "../../../domains/clients/http";
import { requireMember } from "../../../lib/identity";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  return getClient(actor.id, clientId(event));
});
