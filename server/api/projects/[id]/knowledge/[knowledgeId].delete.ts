import { getHeader, getRouterParam } from "h3";
import { z } from "zod";
import { projectId } from "../../../../domains/projects/http";
import { deleteProjectKnowledge } from "../../../../domains/projects/knowledge";
import { requireMember } from "../../../../lib/identity";
import { checkOrigin, fail } from "../../../../lib/security";

export default defineEventHandler(async (event) => {
  checkOrigin(event);
  const actor = await requireMember(event);
  const id = z.uuid().safeParse(getRouterParam(event, "knowledgeId"));
  if (!id.success) fail(404, "Documento knowledge non trovato.");
  return deleteProjectKnowledge(
    actor.id,
    projectId(event),
    id.data,
    getHeader(event, "x-forgia-knowledge-version"),
  );
});
