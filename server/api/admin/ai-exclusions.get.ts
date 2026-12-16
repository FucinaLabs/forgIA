import { requireAdmin } from "../../lib/identity";
import { getOrganizationExclusions } from "../../domains/repositories/exclusions";
export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  return getOrganizationExclusions(actor.id);
});
