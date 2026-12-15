import { requireMember } from "../../../lib/identity";
import { fail, checkOrigin, limited } from "../../../lib/security";
import { z } from "zod";
import { writeProjectPhoto } from "../../../domains/projects/photo";
import { projectId } from "../../../domains/projects/http";
import { readPhotoUpload } from "../../../domains/clients/photo";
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
  const content = await readPhotoUpload(event);
  return writeProjectPhoto(actor.id, id, input.data.revision, content);
});
