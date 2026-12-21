import {
  deleteOrganizationKnowledge,
  parseOrganizationKnowledgeId,
} from "../../../domains/organizations/knowledge";
import { requireAdmin } from "../../../lib/identity";
import { checkOrigin } from "../../../lib/security";

export default defineEventHandler(async (event) => {
  checkOrigin(event);
  const actor = await requireAdmin(event);
  return deleteOrganizationKnowledge(
    actor.id,
    parseOrganizationKnowledgeId(getRouterParam(event, "knowledgeId")),
    getHeader(event, "x-forgia-knowledge-version"),
  );
});
