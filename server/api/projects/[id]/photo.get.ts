import { requireMember } from "../../../lib/identity";
import { readProjectPhoto } from "../../../domains/projects/photo";
import { projectId } from "../../../domains/projects/http";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const id = projectId(event);
  const content = await readProjectPhoto(actor.id, id);
  setHeaders(event, {
    "content-type": "image/webp",
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
  });
  return content;
});
