import { requireMember } from "../../../lib/identity";
import { body, limited } from "../../../lib/security";
import { createSystem } from "../../../domains/ticketing/systems";
import { ticketingSystemSchema } from "../../../../shared/schemas/ticketing";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = await body(event, ticketingSystemSchema);
  await limited(`ticketing-systems-create:${actor.id}`, 30);
  return createSystem(actor.id, input);
});
