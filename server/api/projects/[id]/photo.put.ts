import { projectFieldsSchema } from "../../../../shared/schemas/projects";
import { requireMember } from "../../../lib/identity";
import {
  fail,
  readBoundedBody,
  checkOrigin,
  limited,
} from "../../../lib/security";
import { z } from "zod";
import { writeProjectPhoto } from "../../../domains/projects/photo";
import { projectId } from "../../../domains/projects/http";
import {
  normalizePhoto,
  readPhotoUpload,
} from "../../../domains/clients/photo";
import { getProject } from "../../../domains/projects/queries";
import {
  assertProjectCapability,
  assertProjectEditable,
} from "../../../domains/projects/policy";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const id = projectId(event);
  checkOrigin(event);
  const input = z
    .strictObject({
      revision: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    })
    .safeParse(getQuery(event));
  if (!input.success)
    fail(400, "Controlla i dati inseriti e i limiti indicati nei campi.");
  await limited(
    `projects-photo:${event.context.organization?.id}:${actor.id}`,
    20,
  );
  const project = await getProject(actor.id, id);
  assertProjectCapability(project, "project.update");
  assertProjectEditable(project);
  const type = getHeader(event, "content-type") || "";
  if (type.toLowerCase().startsWith("multipart/form-data")) {
    const raw = await readBoundedBody(event, 2 * 1024 * 1024 + 32 * 1024);
    const invalid = "Controlla i dati inseriti e i limiti indicati nei campi.";
    const form = await new Response(new Uint8Array(raw), {
      headers: { "content-type": type },
    })
      .formData()
      .catch(() => fail(400, invalid));
    const { logo, ...fields } = Object.fromEntries(form);
    const parsed = projectFieldsSchema.safeParse(fields);
    if (
      !(logo instanceof File) ||
      !parsed.success ||
      Array.from(form.keys()).length !== 3
    )
      fail(400, invalid);
    const content = await normalizePhoto(
      event,
      logo.type,
      Buffer.from(await logo.arrayBuffer()),
    );
    return writeProjectPhoto(
      actor.id,
      id,
      input.data.revision,
      content,
      parsed.data,
    );
  }
  const content = await readPhotoUpload(event);
  return writeProjectPhoto(actor.id, id, input.data.revision, content);
});
