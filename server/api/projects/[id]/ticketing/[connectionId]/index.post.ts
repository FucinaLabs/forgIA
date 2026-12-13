import { z } from "zod";
import { requireMember } from "../../../../../lib/identity";
import { body, limited, fail } from "../../../../../lib/security";
import { projectId } from "../../../../../domains/projects/http";
import {
  remove,
  searchTickets,
  ticketStatuses,
} from "../../../../../domains/ticketing/service";
import { ticketSearchSchema } from "../../../../../../shared/schemas/ticketing";
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("statuses") }),
  z.object({ action: z.literal("disconnect") }),
  z.object({ action: z.literal("search"), ...ticketSearchSchema.shape }),
]);
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = await body(event, schema);
  const id = getRouterParam(event, "connectionId") || "";
  if (!z.uuid().safeParse(id).success)
    fail(404, "Collegamento ticketing non trovato.");
  await limited(
    input.action === "disconnect"
      ? `ticketing-connections-remove:${actor.id}`
      : `ticketing:${actor.id}`,
    input.action === "disconnect" ? 30 : 60,
  );
  const project = projectId(event);
  if (input.action === "statuses") return ticketStatuses(actor.id, project, id);
  if (input.action === "search")
    return searchTickets(actor.id, project, id, input);
  return remove(actor.id, project, id);
});
