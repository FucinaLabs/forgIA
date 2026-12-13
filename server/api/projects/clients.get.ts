import { projectSearchSchema } from "../../../shared/schemas/projects";
import { listProjectClients } from "../../domains/projects/queries";
import { requireMember } from "../../lib/identity";
import { fail } from "../../lib/security";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = projectSearchSchema.safeParse(getQuery(event));
  if (!input.success) fail(400, "Filtri non validi.");
  return listProjectClients(actor.id, input.data.q, input.data.page);
});
