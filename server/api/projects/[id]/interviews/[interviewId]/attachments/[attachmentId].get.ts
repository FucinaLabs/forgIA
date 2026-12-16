import { z } from "zod";
import { requireMember } from "../../../../../../lib/identity";
import { fail } from "../../../../../../lib/security";
import { projectId } from "../../../../../../domains/projects/http";
import { readInterviewAttachmentContent } from "../../../../../../domains/interviews/attachments";

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const interviewId = getRouterParam(event, "interviewId") || "";
  const attachmentId = getRouterParam(event, "attachmentId") || "";
  if (
    !z.uuid().safeParse(interviewId).success ||
    !z.uuid().safeParse(attachmentId).success
  )
    fail(404, "Allegato non trovato.");
  const file = await readInterviewAttachmentContent(
    actor.id,
    projectId(event),
    interviewId,
    attachmentId,
  );
  setHeaders(event, {
    "content-type": file.mimeType,
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
  });
  return file.content;
});
