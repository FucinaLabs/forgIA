import { dueOrganizations, type WorkTarget } from "../../lib/periodic";
import { randomUUID } from "node:crypto";
import { lstat, opendir, rm } from "node:fs/promises";
import { join } from "node:path";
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
      // Lost COMMIT acknowledgement or a concurrent idempotent request.
      // Leave the file for housekeeping if the database is unavailable.
      await removeUnreferencedAttachment(
        database,
        writtenFile.companyId,
        writtenFile.interviewId,
        writtenFile.attachmentId,
      ).catch(() => undefined);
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
  await removeUnreferencedAttachment(
    database,
    companyId,
    interviewId,
    attachmentId,
  );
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
       ORDER BY id
       LIMIT 50`,
    )
  ).rows;
  for (const row of legacy) {
    await transaction(async (db) => {
      await lockProjects(db);
      const locked = (
        await db.query<{
          kind: "image" | "text";
          content: Buffer | null;
          textContent: string | null;
        }>(
          `SELECT kind,content,text_content AS "textContent"
           FROM forgia_interview_attachment
           WHERE id=$1 AND NOT stored_on_disk AND (content IS NOT NULL OR text_content IS NOT NULL)
           FOR UPDATE SKIP LOCKED`,
          [row.id],
        )
      ).rows[0];
      if (!locked) return;
      const payload =
        locked.kind === "image"
          ? locked.content
          : locked.textContent !== null
            ? Buffer.from(locked.textContent, "utf8")
            : null;
      if (!payload) return;
      await writeEncryptedAttachmentFile(
        companyId,
        row.interviewId,
        row.id,
        payload,
      );
      await db.query(
        "UPDATE forgia_interview_attachment SET stored_on_disk=true,content=NULL,text_content=NULL WHERE id=$1",
        [row.id],
      );
    }, database);
  }
}

async function migrateLegacyKnowledge(database: pg.Pool, companyId: string) {
  await transaction(async (db) => {
    const projectRows = (
      await db.query<{ id: string; projectId: string; content: string }>(
        `SELECT id::text, project_id::text AS "projectId", content
         FROM forgia_project_knowledge
         WHERE content_encrypted IS NULL AND content IS NOT NULL AND content <> ''
         ORDER BY id
         LIMIT 50
         FOR UPDATE SKIP LOCKED`,
      )
    ).rows;
    for (const row of projectRows) {
      const encrypted = encryptValue(
        row.content,
        "knowledge-content",
        `${companyId}:${row.projectId}:${row.id}`,
      );
      await db.query(
        "UPDATE forgia_project_knowledge SET content=NULL, content_encrypted=$2, byte_length=$3 WHERE id=$1",
        [row.id, encrypted, Buffer.byteLength(row.content, "utf8")],
      );
    }
    const orgRows = (
      await db.query<{ id: string; content: string }>(
        `SELECT id::text, content
         FROM forgia_organization_knowledge
         WHERE content_encrypted IS NULL AND content IS NOT NULL AND content <> ''
         ORDER BY id
         LIMIT 50
         FOR UPDATE SKIP LOCKED`,
      )
    ).rows;
    for (const row of orgRows) {
      const encrypted = encryptValue(
        row.content,
        "knowledge-content",
        `${companyId}:${row.id}`,
      );
      await db.query(
        "UPDATE forgia_organization_knowledge SET content=NULL, content_encrypted=$2, byte_length=$3 WHERE id=$1",
        [row.id, encrypted, Buffer.byteLength(row.content, "utf8")],
      );
    }
  }, database);
}

async function migrateLegacyLogos(database: pg.Pool, companyId: string) {
  await transaction(async (db) => {
    await lockProjects(db);
    const orgPhoto = (
      await db.query<{ content: Buffer }>(
        "SELECT content FROM forgia_organization_photo WHERE id=1 AND content IS NOT NULL FOR UPDATE SKIP LOCKED",
      )
    ).rows[0];
    if (!orgPhoto) return;
    await writeEncryptedLogoFile(
      companyId,
      "organization",
      undefined,
      orgPhoto.content,
    );
    await db.query(
      "UPDATE forgia_organization_photo SET content=NULL, has_photo=true WHERE id=1",
    );
  }, database);
  for (const target of [
    { kind: "clients", table: "forgia_client_photo", col: "client_id" },
    { kind: "projects", table: "forgia_project_photo", col: "project_id" },
  ] as const) {
    const ids = (
      await database.query<{ id: string }>(
        `SELECT ${target.col}::text AS id FROM ${target.table} WHERE NOT stored_on_disk AND content IS NOT NULL ORDER BY ${target.col} LIMIT 50`,
      )
    ).rows;
    for (const item of ids) {
      await transaction(async (db) => {
        await lockProjects(db);
        const locked = (
          await db.query<{ content: Buffer }>(
            `SELECT content FROM ${target.table} WHERE ${target.col}=$1 AND NOT stored_on_disk AND content IS NOT NULL FOR UPDATE SKIP LOCKED`,
            [item.id],
          )
        ).rows[0];
        if (!locked) return;
        await db.query(
          "SELECT id FROM forgia_organization_photo WHERE id=1 FOR SHARE",
        );
        await writeEncryptedLogoFile(
          companyId,
          target.kind,
          item.id,
          locked.content,
        );
        await db.query(
          `UPDATE ${target.table} SET content=NULL, stored_on_disk=true WHERE ${target.col}=$1`,
          [item.id],
        );
      }, database);
    }
  }
}

const UUID_DIR_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ORPHAN_GRACE_MS = 24 * 60 * 60 * 1000;
const STAGING_LEFTOVER_RE = /^\.(?:tmp|bak)-[0-9a-f-]{36}$/i;

// Request IDs are reusable after rollback or deletion. A late cleanup must
// never unlink a replacement between its write and its database commit.
async function removeUnreferencedAttachment(
  database: pg.Pool,
  companyId: string,
  interviewId: string,
  id: string,
) {
  await transaction(async (db) => {
    await lockProjects(db);
    const live = await db.query(
      "SELECT 1 FROM forgia_interview_attachment WHERE interview_id=$1 AND id=$2",
      [interviewId, id],
    );
    if (!live.rowCount)
      await deleteEncryptedAttachmentFile(companyId, interviewId, id);
  }, database);
}

async function sweepStaleFiles(
  database: pg.Pool,
  companyId: string,
  interviewId: string,
  dirPath: string,
  now: number,
  live: ReadonlySet<string>,
) {
  let dir: Awaited<ReturnType<typeof opendir>>;
  try {
    dir = await opendir(dirPath);
  } catch {
    return;
  }
  for await (const entry of dir) {
    if (!entry.isFile()) continue;
    const id = entry.name.endsWith(".enc") ? entry.name.slice(0, -4) : "";
    if (live.has(interviewId + ":" + id)) continue;
    if (!UUID_DIR_RE.test(id) && !STAGING_LEFTOVER_RE.test(entry.name))
      continue;
    const full = join(dirPath, entry.name);
    const info = await lstat(full).catch(() => null);
    if (info && now - info.mtimeMs >= ORPHAN_GRACE_MS) {
      if (id)
        await removeUnreferencedAttachment(
          database,
          companyId,
          interviewId,
          id,
        );
      else await rm(full, { force: true }).catch(() => undefined);
    }
  }
}

async function cleanupOrphanAttachmentDirs(
  database: pg.Pool,
  companyId: string,
) {
  if (!UUID_DIR_RE.test(companyId)) return;
  const now = Date.now();
  const orgDir = join(getConfig().filesDir, "interviews", companyId);
  let dir: Awaited<ReturnType<typeof opendir>>;
  try {
    dir = await opendir(orgDir);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return;
    throw error;
  }
  let removed = 0;
  let batch: string[] = [];
  const flush = async () => {
    if (!batch.length) return;
    const existing = new Set(
      (
        await database.query<{ id: string }>(
          "SELECT id::text FROM forgia_interview WHERE id = ANY($1::uuid[])",
          [batch],
        )
      ).rows.map((r) => r.id),
    );
    const live = new Set(
      (
        await database.query<{ id: string; owner: string }>(
          "SELECT id::text,interview_id::text AS owner FROM forgia_interview_attachment WHERE interview_id=ANY($1::uuid[])",
          [batch],
        )
      ).rows.map((r) => r.owner + ":" + r.id),
    );
    for (const id of batch) {
      if (removed >= 100) break;
      if (!existing.has(id)) {
        await deleteEncryptedInterviewDir(companyId, id);
        removed++;
      } else {
        await sweepStaleFiles(
          database,
          companyId,
          id,
          join(orgDir, id),
          now,
          live,
        );
      }
    }
    batch = [];
  };
  for await (const entry of dir) {
    if (!entry.isDirectory() || !UUID_DIR_RE.test(entry.name)) continue;
    const info = await lstat(join(orgDir, entry.name)).catch(() => null);
    if (!info || now - info.mtimeMs < ORPHAN_GRACE_MS) continue;
    batch.push(entry.name);
    if (batch.length >= 100) {
      await flush();
      if (removed >= 100) break;
    }
  }
  if (removed < 100) await flush();
}

async function cleanupOrganizationInterviews(
  database: pg.Pool,
  companyId: string,
) {
  await migrateLegacyAttachments(database, companyId);
  await migrateLegacyLogos(database, companyId);
  await migrateLegacyKnowledge(database, companyId);
  await database.query(
    `DELETE FROM forgia_invitation
     WHERE accepted_at IS NULL
       AND (expires_at < now() - interval '30 days'
         OR (revoked_at IS NOT NULL AND revoked_at < now() - interval '30 days'))`,
  );
  await database.query(
    "DELETE FROM forgia_ai_login WHERE expires_at < now() - interval '1 day'",
  );
  await database.query(
    "DELETE FROM forgia_jira_oauth_login WHERE expires_at < now() - interval '1 day'",
  );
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
    await removeUnreferencedAttachment(
      database,
      companyId,
      item.interviewId,
      item.id,
    );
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
  await cleanupOrphanAttachmentDirs(database, companyId);
}

export async function cleanupExpiredInterviews(org?: WorkTarget, budget = 100) {
  const companies = org ? [org] : await dueOrganizations(getRootDatabase());
  const targets: { companyId: string; database: pg.Pool }[] = [];
  for (const company of companies) {
    const database = getOrganizationDatabase(
      company.id,
      company.schema_name,
      company.database_key,
    );
    targets.push({ companyId: company.id, database });
  }
  let cleanupBudget = budget;
  for (const target of targets) {
    await cleanupOrganizationInterviews(target.database, target.companyId);
    cleanupBudget -= await drainSessionCleanup(
      target.database,
      undefined,
      cleanupBudget,
    );
  }
  return cleanupBudget;
}

export async function reconcileInterviewInventory() {
  if (getConfig().piCoordinatorUrl && getConfig().piTokenFile) {
    try {
      await reconcileRuntimeSessions(async (ids) => {
        const db = getRootDatabase();
        // An unavailable or partially migrated schema may lack locator rows.
        if (
          (
            await db.query(
              "SELECT 1 FROM public.forgia_organization o WHERE NOT EXISTS (SELECT 1 FROM public.forgia_serving_organization s WHERE s.id=o.id) LIMIT 1",
            )
          ).rowCount
        )
          throw new Error("Incomplete runtime inventory");
        const rows = (
          await db.query(
            "SELECT DISTINCT o.id,o.schema_name,o.database_key FROM public.forgia_interview_locator l JOIN public.forgia_serving_organization o ON o.id=l.organization_id WHERE l.interview_id=ANY($1::uuid[])",
            [ids],
          )
        ).rows;
        return rows.map((o) =>
          getOrganizationDatabase(o.id, o.schema_name, o.database_key),
        );
      });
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
