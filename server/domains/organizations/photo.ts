import type { H3Event } from "h3";
import { accessibleOrganizationRecords } from "./service";
import { getOrganizationDatabase, transaction } from "../../lib/database";
import {
  deleteEncryptedLogoFile,
  readEncryptedLogoFile,
  writeEncryptedLogoFile,
} from "../../lib/file-storage";
import { requireMember } from "../../lib/identity";
import { audit, fail } from "../../lib/security";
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
    database: getOrganizationDatabase(company.id, company.schema_name),
  };
}
export async function readOrganizationPhoto(event: H3Event) {
  const { actor, company, database } = await companyPhotoDatabase(event);
  return transaction(async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    if (
      !(await db.query('SELECT 1 FROM "user" WHERE id=$1', [actor.id])).rowCount
    )
      fail(404, "Organizzazione non disponibile.");
    const row = (
      await db.query<{ hasPhoto: boolean; content: Buffer | null }>(
        'SELECT has_photo AS "hasPhoto", content FROM forgia_organization_photo WHERE id=1',
      )
    ).rows[0];
    if (!row) fail(404, "Immagine non disponibile.");
    if (row.hasPhoto && !row.content) {
      return readEncryptedLogoFile(company.id, "organization").catch(() =>
        fail(404, "Immagine non disponibile."),
      );
    }
    if (!row.content) fail(404, "Immagine non disponibile.");
    return row.content;
  }, database);
}
export async function writeOrganizationPhoto(
  event: H3Event,
  revision: number,
  content: Buffer | null,
) {
  const { actor, database, company } = await companyPhotoDatabase(event);
  let wroteFile = false;
  if (content) {
    await writeEncryptedLogoFile(
      company.id,
      "organization",
      undefined,
      content,
    );
    wroteFile = true;
  }
  try {
    const result = await transaction(async (db) => {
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
        await db.query(
          "SELECT revision FROM forgia_organization_photo WHERE id=1 FOR UPDATE",
        )
      ).rows[0];
      if (row.revision !== revision)
        fail(
          409,
          "I dati sono stati modificati. Aggiorna la pagina e riprova.",
        );
      await db.query(
        "UPDATE forgia_organization_photo SET content=NULL,has_photo=$1,revision=revision+1 WHERE id=1",
        [Boolean(content)],
      );
      await audit(
        db,
        actor.id,
        content ? "company.photo.updated" : "company.photo.removed",
        company.id,
      );
      return { ok: true };
    }, database);
    if (!content) {
      await deleteEncryptedLogoFile(company.id, "organization");
    }
    return result;
  } catch (error) {
    if (wroteFile) {
      await deleteEncryptedLogoFile(company.id, "organization");
    }
    throw error;
  }
}
