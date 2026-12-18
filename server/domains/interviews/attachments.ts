import { randomUUID } from "node:crypto";
import type pg from "pg";
import {
  getOrganizationDatabase,
  getDatabase,
  getRootDatabase,
  transaction,
} from "../../lib/database";
import { fail } from "../../lib/security";
import { lockProjects, projectAudit } from "../projects/policy";
import {
  assertVersion,
  assertUnpublishedContext,
  authorize,
  listInterviewAttachments,
  readInterview,
} from "./store";
import type { AiConnection } from "../../../shared/schemas/ai";
import {
  drainSessionCleanup,
  reconcileRuntimeSessions,
} from "./runtime-sessions";
import { getConfig } from "../../lib/config";
import { encryptValue } from "../../lib/encryption";
import { writeEncryptedLogoFile } from "../../lib/file-storage";
import { recordDiagnostic } from "../audit/diagnostics";
import {
  currentOrganizationId,
  deleteEncryptedAttachmentFile,
  deleteEncryptedInterviewDir,
  readEncryptedAttachmentFile,
  writeEncryptedAttachmentFile,
} from "./attachment-storage";

import {
  INTERVIEW_ATTACHMENT_LIMITS,
  detectImageMime,
  validateTextAttachment,
  validateAttachmentSelection,
} from "../../../shared/interviews/attachments";
export {
  detectImageMime,
  validateTextAttachment,
} from "../../../shared/interviews/attachments";
const EDITABLE_STATES = ["ready", "question", "proposal"];

function sanitizeAttachmentName(raw: string, fallback: string) {
  const clean = raw
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, 240);
  return clean || fallback;
}

type AddAttachmentInput = { kind: "file"; filename: string; data: Buffer };

export async function addInterviewAttachment(
  actor: string,
  projectId: string,
  interviewId: string,
  revision: number,
  input: AddAttachmentInput,
  requestId?: string,
) {
  const database = getDatabase();
  let writtenFile:
    | { companyId: string; interviewId: string; attachmentId: string }
    | undefined;
  try {
    await transaction(async (db) => {
      await lockProjects(db);
      const companyId = await currentOrganizationId(db);
      const row = await readInterview(db, actor, projectId, interviewId);
      if (requestId) {
        const existing = (
          await db.query<{ interviewId: string }>(
            'SELECT interview_id::text AS "interviewId" FROM forgia_interview_attachment WHERE id=$1',
            [requestId],
          )
        ).rows[0];
        if (existing?.interviewId === interviewId) return;
        if (existing) fail(409, "Identificativo allegato già utilizzato.");
      }
      assertVersion(row, revision);
      assertUnpublishedContext(row);
      if (!EDITABLE_STATES.includes(row.state))
        fail(409, "Questo stato non consente di aggiungere allegati.");
      const attachments = await listInterviewAttachments(db, interviewId);
      if (attachments.length >= INTERVIEW_ATTACHMENT_LIMITS.maxCount)
        fail(
          422,
          "Hai raggiunto il limite massimo di allegati per questa intervista.",
        );

      const id = requestId || randomUUID();
      const imageMime = detectImageMime(input.data);
      if (imageMime) {
        const aiRow = (
          await db.query<Pick<AiConnection, "models">>(
            "SELECT models FROM forgia_ai_connection WHERE owner_id=$1 AND provider=$2",
            [actor, row.provider],
          )
        ).rows[0];
        const modelInfo = aiRow?.models.find((item) => item.id === row.model);
        const selectionError = validateAttachmentSelection(
          input.data,
          input.filename,
          attachments,
          modelInfo?.supportsImages !== false,
        );
        if (selectionError) fail(422, selectionError);
        const name = sanitizeAttachmentName(input.filename, "immagine");
        await writeEncryptedAttachmentFile(
          companyId,
          interviewId,
          id,
          input.data,
        );
        writtenFile = { companyId, interviewId, attachmentId: id };
        await db.query(
          `INSERT INTO forgia_interview_attachment(id,interview_id,kind,name,mime_type,size_bytes,stored_on_disk)
             VALUES($1,$2,'image',$3,$4,$5,true)`,
          [id, interviewId, name, imageMime, input.data.length],
        );
      } else {
        const textFile = validateTextAttachment(input.data, input.filename);
        if (!textFile)
          fail(
            400,
            "Formato o dimensione non valida: carica immagini PNG/JPEG/WebP o file testuali (.txt, .log, .md, .json, .csv, .xml, .yaml) fino a 256 KiB.",
          );
        const name = sanitizeAttachmentName(input.filename, "allegato.txt");
        await writeEncryptedAttachmentFile(
          companyId,
          interviewId,
          id,
          Buffer.from(textFile.text, "utf8"),
        );
        writtenFile = { companyId, interviewId, attachmentId: id };
        await db.query(
          `INSERT INTO forgia_interview_attachment(id,interview_id,kind,name,mime_type,size_bytes,stored_on_disk)
             VALUES($1,$2,'text',$3,$4,$5,true)`,
          [id, interviewId, name, textFile.mimeType, input.data.length],
        );
      }
      await db.query(
        "UPDATE forgia_interview SET revision=revision+1,updated_at=now(),output=CASE WHEN state IN ('question','proposal') AND output IS NOT NULL THEN output || '{\"contextDirty\":true}'::jsonb ELSE output END WHERE id=$1",
        [interviewId],
      );
      await projectAudit(
        db,
        actor,
        "project.interview.attachment.added",
        projectId,
        { interviewId },
      );
    }, database);
  } catch (error) {
    if (writtenFile) {
      await deleteEncryptedAttachmentFile(
        writtenFile.companyId,
        writtenFile.interviewId,
        writtenFile.attachmentId,
      );
    }
    throw error;
  }
  return listInterviewAttachmentsInScope(actor, projectId, interviewId);
}

async function listInterviewAttachmentsInScope(
  actor: string,
  projectId: string,
  interviewId: string,
) {
  return transaction(async (db) => {
    const row = await readInterview(db, actor, projectId, interviewId);
    return {
      revision: row.revision,
      attachments: await listInterviewAttachments(db, interviewId),
    };
  });
}

export async function removeInterviewAttachment(
  actor: string,
  projectId: string,
  interviewId: string,
  attachmentId: string,
  revision: number,
) {
  const database = getDatabase();
  const companyId = await transaction(async (db) => {
    await lockProjects(db);
    const company = await currentOrganizationId(db);
    const row = await readInterview(db, actor, projectId, interviewId);
    assertVersion(row, revision);
    assertUnpublishedContext(row);
    if (!EDITABLE_STATES.includes(row.state))
      fail(409, "Questo stato non consente di rimuovere allegati.");
    const deleted = await db.query(
      "DELETE FROM forgia_interview_attachment WHERE id=$1 AND interview_id=$2",
      [attachmentId, interviewId],
    );
    if (!deleted.rowCount) fail(404, "Allegato non trovato.");
    const wasAnalyzed = row.history.some((entry) =>
      (entry.attachments ?? []).some((att) => att.id === attachmentId),
    );
    await db.query(
      wasAnalyzed
        ? "UPDATE forgia_interview SET revision=revision+1,runtime_session_epoch=runtime_session_epoch+1,updated_at=now(),output=CASE WHEN output IS NULL THEN NULL ELSE output || '{\"contextDirty\":true}'::jsonb END WHERE id=$1"
        : "UPDATE forgia_interview SET revision=revision+1,updated_at=now() WHERE id=$1",
      [interviewId],
    );
    await projectAudit(
      db,
      actor,
      "project.interview.attachment.removed",
      projectId,
      { interviewId },
    );
    return company;
  }, database);
  await deleteEncryptedAttachmentFile(companyId, interviewId, attachmentId);
  return listInterviewAttachmentsInScope(actor, projectId, interviewId);
}

export async function readInterviewAttachmentContent(
  actor: string,
  projectId: string,
  interviewId: string,
  attachmentId: string,
) {
  return transaction(async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await authorize(db, actor, projectId);
    const companyId = await currentOrganizationId(db);
    const own = (
      await db.query(
        "SELECT 1 FROM forgia_interview WHERE id=$1 AND project_id=$2 AND owner_id=$3",
        [interviewId, projectId, actor],
      )
    ).rowCount;
    if (!own) fail(404, "Intervista non trovata.");
    const row = (
      await db.query<{
        kind: "image" | "text" | "link";
        mimeType: string;
        storedOnDisk: boolean;
        content: Buffer | null;
        textContent: string | null;
      }>(
        'SELECT kind,mime_type AS "mimeType",stored_on_disk AS "storedOnDisk",content,text_content AS "textContent" FROM forgia_interview_attachment WHERE id=$1 AND interview_id=$2 AND kind IN (\'image\',\'text\')',
        [attachmentId, interviewId],
      )
    ).rows[0];
    if (!row) fail(404, "Allegato non disponibile.");
    if (row.storedOnDisk) {
      try {
        const content = await readEncryptedAttachmentFile(
          companyId,
          interviewId,
          attachmentId,
        );
        return {
          mimeType:
            row.kind === "text" ? "text/plain; charset=utf-8" : row.mimeType,
          content,
        };
      } catch (error) {
        recordDiagnostic({
          source: "server",
          kind: "handled",
          referenceId: attachmentId,
          event: "interview-attachment-decrypt-failed",
          category: "unavailable",
          summary: "Lettura o decifratura allegato su filesystem non riuscita",
          operation: {
            area: "interview",
            name: "interview.attachment.read",
            targetType: "interview",
            targetId: interviewId,
          },
          error,
        });
        fail(404, "Allegato non disponibile.");
      }
    }
    if (row.kind === "image" && row.content) {
      return { mimeType: row.mimeType, content: row.content };
    }
    if (row.kind === "text" && row.textContent !== null) {
      return {
        mimeType: "text/plain; charset=utf-8",
        content: Buffer.from(row.textContent, "utf8"),
      };
    }
    fail(404, "Allegato non disponibile.");
  });
}

export interface StoredTurnAttachment {
  id: string;
  kind: "image" | "text" | "link";
  name: string;
  mimeType: string;
  url: string | null;
  content: Buffer | null;
  textContent: string | null;
}

export async function readTurnAttachmentRows(
  db: pg.PoolClient,
  interviewId: string,
): Promise<StoredTurnAttachment[]> {
  const companyId = await currentOrganizationId(db);
  const rows = (
    await db.query<StoredTurnAttachment & { storedOnDisk?: boolean }>(
      `SELECT id::text,kind,name,mime_type AS "mimeType",url,stored_on_disk AS "storedOnDisk",content,text_content AS "textContent"
       FROM forgia_interview_attachment WHERE interview_id=$1 ORDER BY created_at ASC`,
      [interviewId],
    )
  ).rows;
  return Promise.all(
    rows.map(async ({ storedOnDisk, ...row }) => {
      if (!storedOnDisk || (row.kind !== "image" && row.kind !== "text"))
        return row;
      const payload = await readEncryptedAttachmentFile(
        companyId,
        interviewId,
        row.id,
      );
      return row.kind === "image"
        ? { ...row, content: payload, textContent: null }
        : { ...row, content: null, textContent: payload.toString("utf8") };
    }),
  );
}

export async function resolveTurnAttachments(rows: StoredTurnAttachment[]) {
  if (!rows.length) return undefined;
  const images: { name: string; mimeType: string; data: string }[] = [];
  const documents: {
    kind: "text";
    name: string;
    content: string;
  }[] = [];
  for (const row of rows) {
    if (
      row.kind === "image" &&
      row.content &&
      (row.mimeType === "image/png" ||
        row.mimeType === "image/jpeg" ||
        row.mimeType === "image/webp")
    ) {
      images.push({
        name: row.name,
        mimeType: row.mimeType,
        data: row.content.toString("base64"),
      });
    } else if (row.kind === "text" && row.textContent) {
      documents.push({
        kind: "text",
        name: row.name,
        content: row.textContent,
      });
    }
  }
  if (!images.length && !documents.length) return undefined;
  return { images, documents };
}

export async function deleteInterviewAttachments(
  db: pg.PoolClient,
  interviewId: string,
) {
  const companyId = await currentOrganizationId(db);
  await db.query(
    "DELETE FROM forgia_interview_attachment WHERE interview_id=$1",
    [interviewId],
  );
  await deleteEncryptedInterviewDir(companyId, interviewId);
}

async function migrateLegacyAttachments(database: pg.Pool, companyId: string) {
  const legacy = (
    await database.query<{
      id: string;
      interviewId: string;
      kind: "image" | "text";
      content: Buffer | null;
      textContent: string | null;
    }>(
      `SELECT id::text,interview_id::text AS "interviewId",kind,content,text_content AS "textContent"
       FROM forgia_interview_attachment
       WHERE NOT stored_on_disk AND kind IN ('image','text') AND (content IS NOT NULL OR text_content IS NOT NULL)
       LIMIT 50`,
    )
  ).rows;
  for (const row of legacy) {
    const payload =
      row.kind === "image"
        ? row.content
        : row.textContent !== null
          ? Buffer.from(row.textContent, "utf8")
          : null;
    if (!payload) continue;
    await writeEncryptedAttachmentFile(
      companyId,
      row.interviewId,
      row.id,
      payload,
    );
    await database.query(
      "UPDATE forgia_interview_attachment SET stored_on_disk=true,content=NULL,text_content=NULL WHERE id=$1",
      [row.id],
    );
  }
}

async function migrateLegacyKnowledge(database: pg.Pool, companyId: string) {
  const projectRows = (
    await database.query<{ id: string; projectId: string; content: string }>(
      `SELECT id::text, project_id::text AS "projectId", content
       FROM forgia_project_knowledge
       WHERE content_encrypted IS NULL AND content IS NOT NULL AND content <> ''
       LIMIT 50`,
    )
  ).rows;
  for (const row of projectRows) {
    const encrypted = encryptValue(
      row.content,
      "knowledge-content",
      `${companyId}:${row.projectId}:${row.id}`,
    );
    await database.query(
      "UPDATE forgia_project_knowledge SET content=NULL, content_encrypted=$2, byte_length=$3 WHERE id=$1",
      [row.id, encrypted, Buffer.byteLength(row.content, "utf8")],
    );
  }
  const orgRows = (
    await database.query<{ id: string; content: string }>(
      `SELECT id::text, content
       FROM forgia_organization_knowledge
       WHERE content_encrypted IS NULL AND content IS NOT NULL AND content <> ''
       LIMIT 50`,
    )
  ).rows;
  for (const row of orgRows) {
    const encrypted = encryptValue(
      row.content,
      "knowledge-content",
      `${companyId}:${row.id}`,
    );
    await database.query(
      "UPDATE forgia_organization_knowledge SET content=NULL, content_encrypted=$2, byte_length=$3 WHERE id=$1",
      [row.id, encrypted, Buffer.byteLength(row.content, "utf8")],
    );
  }
}

async function migrateLegacyLogos(database: pg.Pool, companyId: string) {
  const orgPhoto = (
    await database.query<{ content: Buffer }>(
      "SELECT content FROM forgia_organization_photo WHERE id=1 AND content IS NOT NULL",
    )
  ).rows[0];
  if (orgPhoto) {
    await writeEncryptedLogoFile(
      companyId,
      "organization",
      undefined,
      orgPhoto.content,
    );
    await database.query(
      "UPDATE forgia_organization_photo SET content=NULL, has_photo=true WHERE id=1",
    );
  }
  for (const target of [
    { kind: "clients", table: "forgia_client_photo", col: "client_id" },
    { kind: "projects", table: "forgia_project_photo", col: "project_id" },
  ] as const) {
    const rows = (
      await database.query<{ id: string; content: Buffer }>(
        `SELECT ${target.col}::text AS id, content FROM ${target.table} WHERE NOT stored_on_disk AND content IS NOT NULL LIMIT 50`,
      )
    ).rows;
    for (const row of rows) {
      await writeEncryptedLogoFile(companyId, target.kind, row.id, row.content);
      await database.query(
        `UPDATE ${target.table} SET content=NULL, stored_on_disk=true WHERE ${target.col}=$1`,
        [row.id],
      );
    }
  }
}

async function cleanupOrganizationInterviews(
  database: pg.Pool,
  companyId: string,
) {
  await migrateLegacyAttachments(database, companyId);
  await migrateLegacyLogos(database, companyId);
  await migrateLegacyKnowledge(database, companyId);
  const removedAttachments = (
    await database.query<{ id: string; interviewId: string }>(
      `DELETE FROM forgia_interview_attachment a
       USING forgia_interview i
       WHERE a.interview_id = i.id
         AND i.state NOT IN ('running', 'publishing')
         AND i.updated_at < now() - interval '30 days'
       RETURNING a.id::text, a.interview_id::text AS "interviewId"`,
    )
  ).rows;
  for (const item of removedAttachments) {
    await deleteEncryptedAttachmentFile(companyId, item.interviewId, item.id);
  }
  const removedPublished = (
    await database.query<{ id: string }>(
      `DELETE FROM forgia_interview
       WHERE state = 'published'
         AND updated_at < now() - interval '30 days'
       RETURNING id::text`,
    )
  ).rows;
  const removedStale = (
    await database.query<{ id: string }>(
      `DELETE FROM forgia_interview
       WHERE state IN ('ready', 'question', 'proposal', 'uncertain')
         AND updated_at < now() - interval '60 days'
       RETURNING id::text`,
    )
  ).rows;
  for (const item of [...removedPublished, ...removedStale]) {
    await deleteEncryptedInterviewDir(companyId, item.id);
  }
}

export async function cleanupExpiredInterviews() {
  const root = getRootDatabase();
  const companies = (
    await root.query<{ id: string; schema_name: string }>(
      "SELECT id,schema_name FROM public.forgia_organization",
    )
  ).rows;
  const targets: { companyId: string; database: pg.Pool }[] = [];
  if (!companies.length)
    targets.push({
      companyId: "00000000-0000-4000-8000-000000000001",
      database: root,
    });
  for (const company of companies) {
    const database =
      company.schema_name === "organization_default"
        ? root
        : getOrganizationDatabase(company.id, company.schema_name);
    targets.push({ companyId: company.id, database });
  }
  let cleanupBudget = 100;
  for (const target of targets) {
    await cleanupOrganizationInterviews(target.database, target.companyId);
    cleanupBudget -= await drainSessionCleanup(
      target.database,
      undefined,
      cleanupBudget,
    );
  }
  const databases = targets.map((t) => t.database);
  if (getConfig().piCoordinatorUrl && getConfig().piTokenFile) {
    try {
      await reconcileRuntimeSessions(databases);
    } catch {
      recordDiagnostic({
        source: "server",
        kind: "handled",
        event: "runtime-session-reconciliation-deferred",
        category: "unavailable",
        summary:
          "Riconciliazione delle sessioni Pi rinviata; nessuna risorsa non verificata viene eliminata.",
        operation: { area: "runtime", name: "cleanup.orphan-sessions" },
        organizationId: null,
      });
    }
  }
}
