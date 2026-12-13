import { requireMember } from "../../../lib/identity";
import { readCompanyPhoto } from "../../../domains/companies/photo";
export default defineEventHandler(async (event) => {
  await requireMember(event);
  const content = await readCompanyPhoto(event);
  setHeaders(event, {
    "content-type": "image/webp",
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
  });
  return content;
});
