import { z } from "zod";
import { getHeader } from "h3";
import { requireMember } from "../../../../../lib/identity";
import {
  body,
  checkOrigin,
  fail,
  limited,
  readBoundedBody,
} from "../../../../../lib/security";
import { projectId } from "../../../../../domains/projects/http";
import { addInterviewAttachment } from "../../../../../domains/interviews/attachments";
import { interviewLinkAttachmentSchema } from "../../../../../../shared/schemas/saved-interviews";
import {
  setDiagnosticInput,
  setDiagnosticOperation,
} from "../../../../../domains/audit/diagnostics";

const version = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const linkPayloadSchema = interviewLinkAttachmentSchema.extend({
  revision: version,
  requestId: z.uuid().optional(),
});

export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  checkOrigin(event);
  const interviewId = getRouterParam(event, "interviewId") || "";
  if (!z.uuid().safeParse(interviewId).success)
    fail(404, "Intervista non trovata.");
  await limited(
    `interview-attachment:${event.context.organization?.id}:${actor.id}`,
    30,
  );
  const project = projectId(event);
  setDiagnosticOperation(event, {
    area: "interview",
    name: "interview.attachment.add",
    targetType: "interview",
    targetId: interviewId,
  });
  const contentType = getHeader(event, "content-type") || "";
  if (contentType.toLowerCase().startsWith("multipart/form-data")) {
    const raw = await readBoundedBody(event, 5 * 1024 * 1024);
    let form: FormData;
    try {
      form = await new Response(new Uint8Array(raw), {
        headers: { "content-type": contentType },
      }).formData();
    } catch {
      fail(400, "Seleziona un file valido da allegare.");
    }
    const revisionPart = form.get("revision");
    const filePart = form.get("file");
    const parsedRevision = version.safeParse(
      typeof revisionPart === "string" ? Number(revisionPart) : undefined,
    );
    const parsedId = z
      .uuid()
      .optional()
      .safeParse(form.get("requestId") ?? undefined);
    const ext =
      filePart instanceof File && filePart.name.includes(".")
        ? `.${filePart.name.split(".").pop()?.slice(0, 16) || ""}`
        : undefined;
    setDiagnosticInput(
      event,
      {
        kind: "multipart",
        projectId: project,
        interviewId,
        ...(parsedRevision.success ? { revision: parsedRevision.data } : {}),
        ...(parsedId.success && parsedId.data
          ? { requestId: parsedId.data }
          : {}),
        ...(filePart instanceof File
          ? {
              sizeBytes: filePart.size,
              ...(filePart.type ? { mimeType: filePart.type } : {}),
              ...(ext ? { filenameExtension: ext } : {}),
            }
          : {}),
      },
      [{ field: "file", reason: "binary-or-archive" }],
    );
    if (
      !parsedRevision.success ||
      !parsedId.success ||
      !(filePart instanceof File) ||
      !filePart.size
    )
      fail(400, "Controlla i dati dell’allegato.");
    if (filePart.size > 4 * 1024 * 1024)
      fail(413, "L’allegato supera il limite massimo consentito.");
    return addInterviewAttachment(
      actor.id,
      project,
      interviewId,
      parsedRevision.data,
      {
        kind: "file",
        filename: filePart.name || "allegato",
        data: Buffer.from(await filePart.arrayBuffer()),
      },
      parsedId.data,
    );
  }
  const input = await body(event, linkPayloadSchema, 16 * 1024);
  return addInterviewAttachment(
    actor.id,
    project,
    interviewId,
    input.revision,
    {
      kind: "link",
      url: input.url,
      ...(input.name ? { name: input.name } : {}),
    },
    input.requestId,
  );
});
