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
import { recordDiagnostic } from "../audit/diagnostics";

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
  await transaction(async (db) => {
    await lockProjects(db);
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
      await db.query(
        `INSERT INTO forgia_interview_attachment(id,interview_id,kind,name,mime_type,size_bytes,content)
           VALUES($1,$2,'image',$3,$4,$5,$6)`,
        [id, interviewId, name, imageMime, input.data.length, input.data],
      );
    } else {
      const textFile = validateTextAttachment(input.data, input.filename);
      if (!textFile)
        fail(
          400,
          "Formato o dimensione non valida: carica immagini PNG/JPEG/WebP o file testuali (.txt, .log, .md, .json, .csv, .xml, .yaml) fino a 256 KiB.",
        );
      const name = sanitizeAttachmentName(input.filename, "allegato.txt");
      await db.query(
        `INSERT INTO forgia_interview_attachment(id,interview_id,kind,name,mime_type,size_bytes,text_content)
           VALUES($1,$2,'text',$3,$4,$5,$6)`,
        [
          id,
          interviewId,
          name,
          textFile.mimeType,
          input.data.length,
          textFile.text,
        ],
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
  await transaction(async (db) => {
    await lockProjects(db);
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
  }, database);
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
        content: Buffer | null;
        textContent: string | null;
      }>(
        "SELECT kind,mime_type AS \"mimeType\",content,text_content AS \"textContent\" FROM forgia_interview_attachment WHERE id=$1 AND interview_id=$2 AND kind IN ('image','text')",
        [attachmentId, interviewId],
      )
    ).rows[0];
    if (!row) fail(404, "Allegato non disponibile.");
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
  return (
    await db.query<StoredTurnAttachment>(
      `SELECT id::text,kind,name,mime_type AS "mimeType",url,content,text_content AS "textContent"
       FROM forgia_interview_attachment WHERE interview_id=$1 ORDER BY created_at ASC`,
      [interviewId],
    )
  ).rows;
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
  await db.query(
    "DELETE FROM forgia_interview_attachment WHERE interview_id=$1",
    [interviewId],
  );
}

async function cleanupOrganizationInterviews(database: pg.Pool) {
  await database.query(`
    DELETE FROM forgia_interview_attachment a
    USING forgia_interview i
    WHERE a.interview_id = i.id
      AND i.state NOT IN ('running', 'publishing')
      AND i.updated_at < now() - interval '30 days'
  `);
  await database.query(`
    DELETE FROM forgia_interview
    WHERE state = 'published'
      AND updated_at < now() - interval '30 days'
  `);
  await database.query(`
    DELETE FROM forgia_interview
    WHERE state IN ('ready', 'question', 'proposal', 'uncertain')
      AND updated_at < now() - interval '60 days'
  `);
}

export async function cleanupExpiredInterviews() {
  const root = getRootDatabase();
  const companies = (
    await root.query<{ id: string; schema_name: string }>(
      "SELECT id,schema_name FROM public.forgia_organization",
    )
  ).rows;
  const databases: pg.Pool[] = [];
  if (!companies.length) databases.push(root);
  for (const company of companies) {
    const db =
      company.schema_name === "organization_default"
        ? root
        : getOrganizationDatabase(company.id, company.schema_name);
    databases.push(db);
  }
  let cleanupBudget = 100;
  for (const database of databases) {
    await cleanupOrganizationInterviews(database);
    cleanupBudget -= await drainSessionCleanup(
      database,
      undefined,
      cleanupBudget,
    );
  }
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
