import { clientListSchema } from "../../../shared/schemas/clients";
import { listClients } from "../../domains/clients/service";
import { requireMember } from "../../lib/identity";
import { fail } from "../../lib/security";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = clientListSchema.safeParse(getQuery(event));
  if (!input.success) fail(400, "Filtri non validi.");
  return listClients(actor.id, input.data);
});
