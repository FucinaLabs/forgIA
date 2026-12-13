import { clientPersonLookupSchema } from "../../../../../shared/schemas/clients";
import { lookupClientPerson } from "../../../../domains/clients/service";
import { clientId } from "../../../../domains/clients/http";
import { requireMember } from "../../../../lib/identity";
import { body, limited } from "../../../../lib/security";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = await body(event, clientPersonLookupSchema);
  await limited(`clients:lookup:${actor.id}`, 30);
  return lookupClientPerson(actor.id, clientId(event), input.email);
});
