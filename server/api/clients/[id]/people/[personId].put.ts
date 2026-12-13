import { clientAccessSchema } from "../../../../../shared/schemas/clients";
import { updateClientAccess } from "../../../../domains/clients/service";
import { clientId } from "../../../../domains/clients/http";
import { requireMember } from "../../../../lib/identity";
import { body, fail } from "../../../../lib/security";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = await body(event, clientAccessSchema);
  const personId = getRouterParam(event, "personId");
  if (!personId || personId.length > 128) fail(400, "Persona non valida.");
  return updateClientAccess(actor.id, clientId(event), personId, input);
});
