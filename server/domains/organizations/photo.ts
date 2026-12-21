import { randomUUID } from "node:crypto";
import { getHeader } from "h3";
import { normalizePhoto, readPhotoUpload } from "../clients/photo";
import type { H3Event } from "h3";
import { accessibleOrganizationRecords } from "./service";
import { getOrganizationDatabase, transaction } from "../../lib/database";
import {
  readEncryptedLogoFile,
  writeEncryptedLogoFile,
  deleteEncryptedLogoFile,
} from "../../lib/file-storage";
import { recordDiagnostic } from "../audit/diagnostics";
import { requireMember } from "../../lib/identity";
import { audit, fail, readBoundedBody } from "../../lib/security";
import { z } from "zod";
export async function companyPhotoDatabase(event: H3Event) {
  const actor = await requireMember(event);
  const id = getRouterParam(event, "id");
  if (!z.uuid().safeParse(id).success)
    fail(404, "Organizzazione non disponibile.");
  const company = (await accessibleOrganizationRecords(actor.id)).find(
    (c) => c.id === id,
  );
  if (!company) fail(404, "Organizzazione non disponibile.");
  return {
    actor,
    company,
    database: getOrganizationDatabase(
      company.id,
      company.schema_name,
      company.database_key,
    ),
  };
}
export async function readOrganizationPhoto(event: H3Event) {
  const { actor, company, database } = await companyPhotoDatabase(event);
  return transaction(async (db) => {
    if (
      !(await db.query('SELECT 1 FROM "user" WHERE id=$1', [actor.id])).rowCount
    )
      fail(404, "Organizzazione non disponibile.");
    const row = (
      await db.query<{
        hasPhoto: boolean;
        content: Buffer | null;
        file_id: string | null;
      }>(
        'SELECT has_photo AS "hasPhoto", content,file_id FROM forgia_organization_photo WHERE id=1 FOR SHARE',
      )
    ).rows[0];
    if (!row) fail(404, "Immagine non disponibile.");
    if (row.hasPhoto && !row.content) {
      return readEncryptedLogoFile(
        company.id,
        "organization",
        row.file_id ?? undefined,
      ).catch((error) => {
        recordDiagnostic({
          source: "server",
          kind: "handled",
          referenceId: company.id,
          event: "organization-logo-decrypt-failed",
          category: "unavailable",
          summary: "Lettura o decifratura logo organizzazione non riuscita",
          operation: {
            area: "organization",
            name: "organization.photo.read",
            targetType: "organization",
            targetId: company.id,
          },
          error,
        });
        fail(404, "Immagine non disponibile.");
      });
    }
    if (!row.content) fail(404, "Immagine non disponibile.");
    return row.content;
  }, database);
}
export const profileSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(4000),
});

export async function readOrganizationUpload(event: H3Event) {
  const type = getHeader(event, "content-type") || "";
  if (!type.toLowerCase().startsWith("multipart/form-data"))
    return { content: await readPhotoUpload(event) };
  const raw = await readBoundedBody(event, 2 * 1024 * 1024 + 32 * 1024);
  const form = await new Response(new Uint8Array(raw), {
    headers: { "content-type": type },
  })
    .formData()
    .catch(() =>
      fail(400, "Controlla i dati inseriti e i limiti indicati nei campi."),
    );
  const file = form.get("logo");
  const parsed = profileSchema.safeParse({
    name: form.get("name"),
    description: form.get("description"),
  });
  if (
    !(file instanceof File) ||
    !parsed.success ||
    Array.from(form.keys()).length !== 3
  )
    fail(400, "Controlla i dati inseriti e i limiti indicati nei campi.");
  const content = await normalizePhoto(
    event,
    file.type,
    Buffer.from(await file.arrayBuffer()),
  );
  return { content, profile: parsed.data };
}

export async function writeOrganizationPhoto(
  event: H3Event,
  revision: number,
  content: Buffer | null,
  profile?: z.infer<typeof profileSchema>,
) {
  const { actor, database, company } = await companyPhotoDatabase(event);
  const scope =
    getHeader(event, "x-forgia-organization") ||
    getHeader(event, "x-forgia-company");
  if (profile && scope && scope !== company.id)
    fail(403, "Permesso amministrativo revocato.");
  const version = content ? randomUUID() : null;
  let staged = false;
  try {
    const retired = await transaction(async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(50481501)");
      if (
        !(
          await db.query('SELECT 1 FROM "user" WHERE id=$1 AND "isAdmin"', [
            actor.id,
          ])
        ).rowCount
      )
        fail(403, "È richiesto un amministratore di ForgIA.");
      const row = (
        await db.query<{ revision: number; file_id: string | null }>(
          "SELECT revision,file_id FROM forgia_organization_photo WHERE id=1 FOR UPDATE",
        )
      ).rows[0];
      if (!row || row.revision !== revision)
        fail(
          409,
          "I dati sono stati modificati. Aggiorna la pagina e riprova.",
        );
      if (profile) {
        const changed = await db.query(
          "UPDATE forgia_instance SET name=$1,description=$2 WHERE id=1",
          [profile.name, profile.description],
        );
        if (!changed.rowCount) fail(404, "Organizzazione non disponibile.");
        await audit(db, actor.id, "instance.settings.updated");
      }
      // Never replace bytes referenced by a committed row, even transiently.
      if (content && version) {
        await writeEncryptedLogoFile(
          company.id,
          "organization",
          version,
          content,
        );
        staged = true;
      }
      await db.query(
        "UPDATE forgia_organization_photo SET content=NULL,has_photo=$1,file_id=$2,revision=revision+1 WHERE id=1",
        [Boolean(content), version],
      );
      await audit(
        db,
        actor.id,
        content ? "company.photo.updated" : "company.photo.removed",
        company.id,
      );
      return row.file_id;
    }, database);
    // FOR SHARE readers of the old version drained before the update.
    await deleteEncryptedLogoFile(
      company.id,
      "organization",
      retired ?? undefined,
    );
    return { ok: true };
  } catch (error) {
    if (staged && version) {
      // A lost COMMIT acknowledgement is ambiguous. Wait for its row lock
      // and only discard this request's UUID if it was not selected.
      const current = await database
        .query(
          "SELECT file_id FROM forgia_organization_photo WHERE id=1 FOR SHARE",
        )
        .catch(() => null);
      if (current?.rows[0] && current.rows[0].file_id !== version)
        await deleteEncryptedLogoFile(company.id, "organization", version);
    }
    throw error;
  }
}
