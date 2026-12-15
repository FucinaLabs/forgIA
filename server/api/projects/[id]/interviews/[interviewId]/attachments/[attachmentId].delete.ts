import { z } from "zod";
import { requireMember } from "../../../../../../lib/identity";
import { checkOrigin, fail, limited } from "../../../../../../lib/security";
import { projectId } from "../../../../../../domains/projects/http";
import { removeInterviewAttachment } from "../../../../../../domains/interviews/attachments";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  checkOrigin(event);
  const interviewId = getRouterParam(event, "interviewId") || "";
  const attachmentId = getRouterParam(event, "attachmentId") || "";
  if (
    !z.uuid().safeParse(interviewId).success ||
    !z.uuid().safeParse(attachmentId).success
  )
    fail(404, "Allegato non trovato.");
  const parsed = z
    .strictObject({
      revision: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    })
    .safeParse(getQuery(event));
  if (!parsed.success)
    fail(400, "Controlla i dati inseriti e i limiti indicati nei campi.");
  await limited(
    `interview-attachment:${event.context.organization?.id}:${actor.id}`,
    30,
  );
  return removeInterviewAttachment(
    actor.id,
    projectId(event),
    interviewId,
    attachmentId,
    parsed.data.revision,
  );
});
