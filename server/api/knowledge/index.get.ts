import { listOrganizationKnowledge } from "../../domains/organizations/knowledge";
import { requireMember } from "../../lib/identity";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  return listOrganizationKnowledge(actor.id);
});
