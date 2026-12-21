import { organizationKnowledgePatchSchema } from "../../../../shared/schemas/knowledge";
import {
  parseOrganizationKnowledgeId,
  updateOrganizationKnowledge,
} from "../../../domains/organizations/knowledge";
import { requireAdmin } from "../../../lib/identity";
import { body } from "../../../lib/security";

export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  const id = parseOrganizationKnowledgeId(getRouterParam(event, "knowledgeId"));
  const input = await body(event, organizationKnowledgePatchSchema, 256 * 1024);
  return updateOrganizationKnowledge(
    actor.id,
    id,
    input,
    getHeader(event, "x-forgia-knowledge-version"),
  );
});
