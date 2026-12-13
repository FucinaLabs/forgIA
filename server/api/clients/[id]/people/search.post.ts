import { clientPersonSearchSchema } from "../../../../../shared/schemas/clients";
import { searchClientPeople } from "../../../../domains/clients/service";
import { clientId } from "../../../../domains/clients/http";
import { requireMember } from "../../../../lib/identity";
import { body, limited } from "../../../../lib/security";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = await body(event, clientPersonSearchSchema);
  await limited(`clients:lookup:${actor.id}`, 30);
  return searchClientPeople(actor.id, clientId(event), input.q);
});
