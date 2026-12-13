import { requireMember } from "../../../../lib/identity";
import { body, limited } from "../../../../lib/security";
import { projectId } from "../../../../domains/projects/http";
import { createConnection } from "../../../../domains/ticketing/service";
import { ticketingConnectionSchema } from "../../../../../shared/schemas/ticketing";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = await body(event, ticketingConnectionSchema);
  await limited(`ticketing-connections-create:${actor.id}`, 30);
  return createConnection(actor.id, projectId(event), input);
});
