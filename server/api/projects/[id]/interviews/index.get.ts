import { getQuery } from "h3";
import { z } from "zod";
import { fail } from "../../../../lib/security";
import { requireMember } from "../../../../lib/identity";
import { projectId } from "../../../../domains/projects/http";
import { listInterviews } from "../../../../domains/interviews/store";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const input = z
    .strictObject({ connectionId: z.uuid().optional() })
    .safeParse(getQuery(event));
  if (!input.success) fail(400, "Controlla questo campo.");
  return listInterviews(actor.id, projectId(event), input.data.connectionId);
});
