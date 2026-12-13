import { requireAdmin } from "../../../lib/identity";
import { fail } from "../../../lib/security";
import { capabilityPeople } from "../../../domains/access/capability-people";

export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  const id = getQuery(event).id;
  if (typeof id !== "string") fail(400, "Capability non valida.");
  return capabilityPeople(actor.id, id);
});
