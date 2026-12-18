import { listOrganizationKnowledge } from "../../../domains/organizations/knowledge";
import { requireAdmin } from "../../../lib/identity";

export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  return listOrganizationKnowledge(actor.id);
});
