import { requireMember } from "../../../lib/identity";
import { clientId } from "../../../domains/clients/http";
import { readClientPhoto } from "../../../domains/clients/service";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  const content = await readClientPhoto(actor.id, clientId(event));
  setHeaders(event, {
    "content-type": "image/webp",
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
  });
  return content;
});
