import { z } from "zod";
import { requireMember } from "../../../../../lib/identity";
import { fail } from "../../../../../lib/security";
import { projectId } from "../../../../../domains/projects/http";
import { getInterview } from "../../../../../domains/interviews/store";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event),
    id = getRouterParam(event, "interviewId") || "";
  if (!z.uuid().safeParse(id).success) fail(404, "Intervista non trovata.");
  return getInterview(actor.id, projectId(event), id);
});
