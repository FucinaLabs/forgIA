import { getRootDatabase } from "../../lib/database";
import type { DiagnosticsPage } from "../../../shared/types/diagnostics";
import type pg from "pg";

// Diagnostic writes are best effort and bounded: a broken database or error storm
// must not block request handling or consume the entire connection pool.
let pending = 0;
let windowStart = 0;
let windowCount = 0;
let lastDropNotice = 0;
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
  try {
    database = getRootDatabase();
  } catch {
    pending--;
    return;
  }
  void database
    .query(
      "INSERT INTO public.forgia_diagnostic (source, reference_id, event, details) VALUES ($1, $2, $3, $4::jsonb)",
      [
        entry.source,
        entry.referenceId || null,
        entry.event,
        JSON.stringify(entry.details),
      ],
    )
    .catch(() => {
      // stderr remains the fallback if persistence is unavailable.
    })
    .finally(() => {
      pending--;
    });
}

export async function readDiagnostics(
  page: number,
  pageSize: number,
  search: string,
): Promise<DiagnosticsPage> {
  const result = await getRootDatabase().query(
    `WITH filtered AS (
      SELECT id::text, created_at AS "createdAt", source, reference_id::text AS "referenceId", event, details
      FROM public.forgia_diagnostic
      WHERE $1 = '' OR strpos(lower(coalesce(reference_id::text, '') || ' ' || event || ' ' || source || ' ' || details::text), lower($1)) > 0
    ), page_rows AS (SELECT * FROM filtered ORDER BY id::bigint DESC LIMIT $2 OFFSET $3)
    SELECT coalesce((SELECT json_agg(page_rows) FROM page_rows), '[]'::json) AS items,
      (SELECT count(*)::int FROM filtered) AS total`,
    [search, pageSize, (page - 1) * pageSize],
  );
  const { items, total } = result.rows[0];
  return { items, total, page, pageSize, hasMore: page * pageSize < total };
}
