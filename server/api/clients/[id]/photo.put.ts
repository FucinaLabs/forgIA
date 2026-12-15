import { z } from "zod";
import { requireMember } from "../../../lib/identity";
import { checkOrigin, fail, limited } from "../../../lib/security";
import { clientId } from "../../../domains/clients/http";
import { getClient, writeClientPhoto } from "../../../domains/clients/service";
import { readPhotoUpload } from "../../../domains/clients/photo";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  checkOrigin(event);
  const id = clientId(event);
  const input = z
    .strictObject({
      revision: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    })
    .safeParse(getQuery(event));
  if (!input.success)
    fail(400, "Controlla i dati inseriti e i limiti indicati nei campi.");
  const client = await getClient(actor.id, id);
  if (!client.capabilities.includes("client.update"))
    fail(403, "Non hai la capability richiesta su questo cliente.");
  if (client.deletedAt)
    fail(409, "Ripristina il cliente prima di modificarlo.");
  await limited(
    `client-photo:${event.context.organization?.id}:${actor.id}`,
    20,
  );
  const content = await readPhotoUpload(event);
  return writeClientPhoto(actor.id, id, input.data.revision, content);
});
