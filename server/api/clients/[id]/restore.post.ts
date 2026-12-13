import { clientRevisionSchema } from "../../../../shared/schemas/clients";
import { changeClientState } from "../../../domains/clients/service";
import { clientId } from "../../../domains/clients/http";
import { requireMember } from "../../../lib/identity";
import { body } from "../../../lib/security";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = await body(event, clientRevisionSchema);
  return changeClientState(
    actor.id,
    clientId(event),
    "restore",
    input.revision,
  );
});
