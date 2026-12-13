import { removeClientAccess } from "../../../../domains/clients/service";
import { clientId } from "../../../../domains/clients/http";
import { requireMember } from "../../../../lib/identity";
import { body, fail } from "../../../../lib/security";
import { clientRevisionSchema } from "../../../../../shared/schemas/clients";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = await body(event, clientRevisionSchema);
  const personId = getRouterParam(event, "personId");
  if (!personId || personId.length > 128) fail(400, "Persona non valida.");
  return removeClientAccess(
    actor.id,
    clientId(event),
    personId,
    input.revision,
  );
});
