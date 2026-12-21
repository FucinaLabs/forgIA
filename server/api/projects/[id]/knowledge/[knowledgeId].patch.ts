import { getHeader, getRouterParam } from "h3";
import { z } from "zod";
import { projectKnowledgePatchSchema } from "../../../../../shared/schemas/knowledge";
import { projectId } from "../../../../domains/projects/http";
import { updateProjectKnowledge } from "../../../../domains/projects/knowledge";
import { requireMember } from "../../../../lib/identity";
import { body, fail } from "../../../../lib/security";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const id = z.uuid().safeParse(getRouterParam(event, "knowledgeId"));
  if (!id.success) fail(404, "Documento knowledge non trovato.");
  const input = await body(event, projectKnowledgePatchSchema, 256 * 1024);
  return updateProjectKnowledge(
    actor.id,
    projectId(event),
    id.data,
    input,
    getHeader(event, "x-forgia-knowledge-version"),
  );
});
