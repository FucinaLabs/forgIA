import { projectListSchema } from "../../../shared/schemas/projects";
import { listProjects } from "../../domains/projects/queries";
import { requireMember } from "../../lib/identity";
import { fail } from "../../lib/security";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = projectListSchema.safeParse(getQuery(event));
  if (!input.success) fail(400, "Filtri non validi.");
  return listProjects(actor.id, input.data);
});
