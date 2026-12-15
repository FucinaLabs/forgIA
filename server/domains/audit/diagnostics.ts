import { getContext } from "unctx";
import type { H3Event } from "h3";
import { encryptValue, decryptValue } from "../../lib/encryption";
import { getRootDatabase } from "../../lib/database";
import type { DiagnosticsPage } from "../../../shared/types/diagnostics";
import type pg from "pg";

// Diagnostic writes are best effort and bounded: a broken database or error storm
// must not block request handling or consume the entire connection pool.
let pending = 0;
let windowStart = 0;
let windowCount = 0;
let lastDropNotice = 0;
let lastStorageFailureNotice = 0;
function reportStorageFailure() {
  const now = Date.now();
  if (now - lastStorageFailureNotice < 60000) return;
  lastStorageFailureNotice = now;
  console.warn(JSON.stringify({ event: "diagnostic-storage-failed" }));
}
const diagnosticScope = (organizationId: string | null) =>
  organizationId || "installation";
export async function encryptLegacyDiagnostics(database: pg.Pool) {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(50481502)");
    const old = await client.query<{ id: string; details: unknown }>(
      "SELECT id::text, details FROM public.forgia_diagnostic WHERE details_encrypted IS NULL FOR UPDATE",
    );
    for (const row of old.rows)
      await client.query(
        "UPDATE public.forgia_diagnostic SET details_encrypted=$2,details='{}'::jsonb WHERE id=$1",
        [
          row.id,
          encryptValue(
            JSON.stringify(row.details),
            "diagnostic",
            diagnosticScope(null),
          ),
        ],
      );
    await client.query(
      "ALTER TABLE public.forgia_diagnostic VALIDATE CONSTRAINT diagnostic_no_plaintext",
    );
    await client.query(
      "ALTER TABLE public.forgia_diagnostic ALTER COLUMN details_encrypted SET NOT NULL",
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
export async function cleanupDiagnostics(database: pg.Pool) {
  await database.query(`DELETE FROM public.forgia_diagnostic
    WHERE created_at < now() - interval '30 days'
       OR id < coalesce((SELECT id FROM public.forgia_diagnostic ORDER BY id DESC OFFSET 99999 LIMIT 1), 0)`);
}
export function recordDiagnostic(entry: {
  source: "server" | "interview";
  referenceId?: string;
  event: string;
  details: Record<string, unknown>;
  organizationId?: string;
}) {
  const now = Date.now();
  if (now - windowStart >= 60000) {
    windowStart = now;
    windowCount = 0;
  }
  if (pending >= 5 || windowCount >= 60) {
    if (now - lastDropNotice >= 60000) {
      lastDropNotice = now;
      console.warn(JSON.stringify({ event: "diagnostic-storage-limited" }));
    }
    return;
  }
  pending++;
  windowCount++;
  let database: pg.Pool;
  let encrypted: Buffer;
  const event = getContext<{ event: H3Event }>("nitro-app").tryUse()?.event;
  const organizationId =
    entry.organizationId ??
    (typeof event?.context.diagnosticOrganizationId === "string"
      ? event.context.diagnosticOrganizationId
      : null);
  try {
    database = getRootDatabase();
    encrypted = encryptValue(
      JSON.stringify(entry.details),
      "diagnostic",
      diagnosticScope(organizationId),
    );
  } catch {
    pending--;
    reportStorageFailure();
    return;
  }
  void database
    .query(
      "INSERT INTO public.forgia_diagnostic (source, reference_id, event, details_encrypted, organization_id) VALUES ($1, $2, $3, $4, $5)",
      [
        entry.source,
        entry.referenceId || null,
        entry.event,
        encrypted,
        organizationId,
      ],
    )
    .catch(() => {
      reportStorageFailure();
    })
    .finally(() => {
      pending--;
    });
}

interface StoredDiagnostic {
  id: string;
  createdAt: string;
  source: "server" | "interview";
  referenceId: string | null;
  event: string;
  organizationId: string | null;
  encrypted: Buffer;
}
export async function readDiagnostics(
  page: number,
  pageSize: number,
  search: string,
  organizationId: string | null,
): Promise<DiagnosticsPage> {
  const database = getRootDatabase();
  const items: DiagnosticsPage["items"] = [];
  const term = search.toLowerCase();
  if (!term) {
    const count = await database.query<{ total: number }>(
      "SELECT count(*)::int AS total FROM public.forgia_diagnostic WHERE ($1::uuid IS NULL OR organization_id=$1)",
      [organizationId],
    );
    const pageRows = await database.query<StoredDiagnostic>(
      `SELECT id::text, created_at AS "createdAt", source, reference_id::text AS "referenceId", event,
        organization_id::text AS "organizationId", details_encrypted AS encrypted
       FROM public.forgia_diagnostic WHERE ($1::uuid IS NULL OR organization_id=$1)
       ORDER BY id DESC LIMIT $2 OFFSET $3`,
      [organizationId, pageSize, (page - 1) * pageSize],
    );
    const pageItems = pageRows.rows.map((row) => ({
      id: row.id,
      createdAt: row.createdAt,
      source: row.source,
      referenceId: row.referenceId,
      event: row.event,
      details: JSON.parse(
        decryptValue(
          row.encrypted,
          "diagnostic",
          diagnosticScope(row.organizationId),
        ),
      ) as Record<string, unknown>,
    }));
    const total = count.rows[0]?.total ?? 0;
    return {
      items: pageItems,
      total,
      page,
      pageSize,
      hasMore: page * pageSize < total,
    };
  }
  let total = 0;
  let before: string | null = null;
  while (true) {
    const batch: pg.QueryResult<StoredDiagnostic> =
      await database.query<StoredDiagnostic>(
        `SELECT id::text, created_at AS "createdAt", source, reference_id::text AS "referenceId", event,
        organization_id::text AS "organizationId", details_encrypted AS encrypted
       FROM public.forgia_diagnostic
       WHERE ($1::uuid IS NULL OR organization_id=$1) AND ($2::bigint IS NULL OR id<$2)
       ORDER BY id DESC LIMIT 500`,
        [organizationId, before],
      );
    for (const row of batch.rows) {
      const details: Record<string, unknown> = JSON.parse(
        decryptValue(
          row.encrypted,
          "diagnostic",
          diagnosticScope(row.organizationId),
        ),
      );
      if (
        term &&
        !`${row.referenceId || ""} ${row.event} ${row.source} ${JSON.stringify(details)}`
          .toLowerCase()
          .includes(term)
      )
        continue;
      if (total >= (page - 1) * pageSize && items.length < pageSize)
        items.push({
          id: row.id,
          createdAt: row.createdAt,
          source: row.source,
          referenceId: row.referenceId,
          event: row.event,
          details,
        });
      total++;
    }
    if (batch.rows.length < 500) break;
    before = batch.rows[batch.rows.length - 1]!.id;
  }
  return { items, total, page, pageSize, hasMore: page * pageSize < total };
}
