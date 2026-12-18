import { organizationKnowledgeInputSchema } from "../../../../shared/schemas/knowledge";
import { createOrganizationKnowledge } from "../../../domains/organizations/knowledge";
import { requireAdmin } from "../../../lib/identity";
import { body } from "../../../lib/security";

export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  const input = await body(event, organizationKnowledgeInputSchema, 128 * 1024);
  const item = await createOrganizationKnowledge(actor.id, input);
  setResponseStatus(event, 201);
  return item;
});
