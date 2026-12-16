import { recordDiagnostic } from "../audit/diagnostics";
import { failureCategory } from "../audit/failure";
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

export function extractLinkText(
  contentType: string,
  raw: string,
): { readable: boolean; text: string } {
  const mime = contentType.split(";")[0]?.trim().toLowerCase() || "";
  if (
    mime &&
    !mime.startsWith("text/") &&
    mime !== "application/json" &&
    mime !== "application/xml" &&
    mime !== "application/xhtml+xml"
  )
    return {
      readable: false,
      text: "Contenuto non leggibile pubblicamente (formato binario o non testuale).",
    };
  let text = raw;
  if (mime === "text/html" || mime === "application/xhtml+xml") {
    text = text
      .replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/\s+/g, " ")
      .trim();
  } else {
    text = text.trim();
  }
  if (!text)
    return {
      readable: false,
      text: "Contenuto non leggibile pubblicamente (pagina vuota o solo script lato client).",
    };
  return {
    readable: true,
    text: text.slice(0, INTERVIEW_ATTACHMENT_LIMITS.maxLinkChars),
  };
}

function isBlockedLinkHost(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return (
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host === "0.0.0.0" ||
      host === "::1" ||
      host.startsWith("127.") ||
      host.startsWith("169.254.") ||
      host.startsWith("fe80:") ||
      host === "metadata.google.internal" ||
      host === "pi-coordinator" ||
      host === "ai-worker" ||
      host === "database"
    );
  } catch {
    return true;
  }
}

async function fetchLinkContext(
  url: string,
  interviewId: string,
): Promise<string> {
  const started = Date.now();
  if (isBlockedLinkHost(url)) {
    return "Contenuto non leggibile pubblicamente (host locale o interno non consentito).";
  }
  try {
    const response = await fetch(url, {
      method: "GET",
      credentials: "omit",
      redirect: "error",
      headers: {
        Accept: "text/markdown, text/plain, application/json, text/html;q=0.9",
        "User-Agent": "ForgIA/1.0",
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      recordDiagnostic({
        source: "interview",
        kind: "handled",
        referenceId: interviewId,
        event: "attachment-link-failed",
        category: "http-response",
        summary: `Lettura link allegato non riuscita (HTTP ${response.status})`,
        operation: {
          area: "interview",
          name: "interview.attachment.link",
          step: "fetch",
          targetType: "interview",
          targetId: interviewId,
          durationMs: Date.now() - started,
        },
        external: {
          service: "http-link",
          status: response.status,
        },
        input: {
          fields: { interviewId, kind: "link" },
          omitted: [
            {
              field: "attachmentUrl",
              reason: "omitted-may-contain-credentials",
            },
          ],
        },
        extraSecrets: [url],
        details: { reason: "http-response", status: response.status },
      });
      return `Contenuto non leggibile pubblicamente (stato HTTP ${response.status}; potrebbe richiedere autenticazione).`;
    }
    const contentType = response.headers.get("content-type") || "";
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      const remaining = INTERVIEW_ATTACHMENT_LIMITS.maxLinkResponseBytes - size;
      if (remaining <= 0) {
        await response.body.cancel().catch(() => undefined);
        break;
      }
      const slice =
        chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      chunks.push(slice);
      size += slice.length;
      if (size >= INTERVIEW_ATTACHMENT_LIMITS.maxLinkResponseBytes) {
        await response.body.cancel().catch(() => undefined);
        break;
      }
    }
    const raw = Buffer.concat(chunks).toString("utf8");
    const extracted = extractLinkText(contentType, raw);
    return extracted.text;
  } catch (error) {
    const reason = failureCategory(error);
    recordDiagnostic({
      source: "interview",
      kind: "handled",
      referenceId: interviewId,
      event: "attachment-link-failed",
      category: reason,
      summary: `Lettura link allegato non riuscita: ${reason}`,
      operation: {
        area: "interview",
        name: "interview.attachment.link",
        step: "fetch",
        targetType: "interview",
        targetId: interviewId,
        durationMs: Date.now() - started,
      },
      external: {
        service: "http-link",
      },
      input: {
        fields: { interviewId, kind: "link" },
        omitted: [
          { field: "attachmentUrl", reason: "omitted-may-contain-credentials" },
        ],
      },
      extraSecrets: [url],
      error,
      details: { reason },
    });
    return "Contenuto non leggibile pubblicamente (connessione non riuscita, timeout o login richiesto).";
  }
}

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
      "UPDATE forgia_interview SET revision=revision+1,updated_at=now(),output=CASE WHEN state='proposal' AND output IS NOT NULL THEN output || '{\"contextDirty\":true}'::jsonb ELSE output END WHERE id=$1",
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

function extractInlineLinkUrls(
  texts: readonly string[],
  excludeUrls: ReadonlySet<string> = new Set(),
  limit = 5,
): string[] {
  if (limit <= 0) return [];
  const seen = new Set(excludeUrls);
  const found: string[] = [];
  for (const text of texts) {
    if (!text) continue;
    for (const match of text.matchAll(/https?:\/\/[^\s<>()[\]"'`]+/gi)) {
      const candidate = match[0].replace(/[.,;:!?)]+$/, "");
      if (seen.has(candidate)) continue;
      let parsed: URL;
      try {
        parsed = new URL(candidate);
      } catch {
        continue;
      }
      if (
        (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
        parsed.username ||
        parsed.password ||
        isBlockedLinkHost(parsed.href)
      )
        continue;
      seen.add(parsed.href);
      found.push(parsed.href);
      if (found.length >= limit) return found;
    }
  }
  return found;
}

export async function resolveTurnAttachments(
  rows: StoredTurnAttachment[],
  interviewId: string,
  inlineTexts: readonly string[] = [],
) {
  const images: { name: string; mimeType: string; data: string }[] = [];
  const documents: {
    kind: "text" | "link";
    name: string;
    url?: string;
    content: string;
  }[] = [];
  const seenUrls = new Set<string>();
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
    } else if (row.kind === "link" && row.url) {
      seenUrls.add(row.url);
      documents.push({
        kind: "link",
        name: row.name,
        url: row.url,
        content: await fetchLinkContext(row.url, interviewId),
      });
    }
  }
  const inlineLimit = Math.min(
    5,
    Math.max(0, INTERVIEW_ATTACHMENT_LIMITS.maxCount - documents.length),
  );
  const inlineUrls = extractInlineLinkUrls(inlineTexts, seenUrls, inlineLimit);
  if (inlineUrls.length) {
    const fetched = await Promise.all(
      inlineUrls.map(async (url) => ({
        kind: "link" as const,
        name: new URL(url).hostname,
        url,
        content: await fetchLinkContext(url, interviewId),
      })),
    );
    documents.push(...fetched);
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
  if (!companies.length) {
    await cleanupOrganizationInterviews(root);
    return;
  }
  for (const company of companies) {
    const db =
      company.schema_name === "organization_default"
        ? root
        : getOrganizationDatabase(company.id, company.schema_name);
    await cleanupOrganizationInterviews(db);
  }
}
