import { requireMember } from "../../../lib/identity";
import { fail, checkOrigin, limited } from "../../../lib/security";
import { z } from "zod";
import {
  writeOrganizationPhoto,
  companyPhotoDatabase,
} from "../../../domains/organizations/photo";
import { readPhotoUpload } from "../../../domains/clients/photo";
export default defineEventHandler(async (event) => {
  const actor = await requireMember(event);
  checkOrigin(event);
  const input = z
    .strictObject({
      revision: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    })
    .safeParse(getQuery(event));
  if (!input.success)
    fail(400, "Controlla i dati inseriti e i limiti indicati nei campi.");
  const id = getRouterParam(event, "id");
  if (!z.uuid().safeParse(id).success) fail(400, "Organizzazione non valida.");
  await limited(`companies-photo:${id}:${actor.id}`, 20);
  const { database } = await companyPhotoDatabase(event);
  if (
    !(
      await database.query('SELECT 1 FROM "user" WHERE id=$1 AND "isAdmin"', [
        actor.id,
      ])
    ).rowCount
  )
    fail(403, "È richiesto un amministratore di ForgIA.");
  const content = await readPhotoUpload(event);
  return writeOrganizationPhoto(event, input.data.revision, content);
});
