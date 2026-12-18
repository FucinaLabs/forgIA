import { projectKnowledgeInputSchema } from "../../../../../shared/schemas/knowledge";
import { projectId } from "../../../../domains/projects/http";
import { createProjectKnowledge } from "../../../../domains/projects/knowledge";
import { requireMember } from "../../../../lib/identity";
import { body } from "../../../../lib/security";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = await body(event, projectKnowledgeInputSchema, 128 * 1024);
  const item = await createProjectKnowledge(actor.id, projectId(event), input);
  setResponseStatus(event, 201);
  return item;
});
