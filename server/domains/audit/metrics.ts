import { readFile } from "node:fs/promises";
import { getConfig } from "../../lib/config";
import { getRootDatabase, transaction } from "../../lib/database";
import { getMonitorSettings } from "./monitor-settings";
import {
  runtimeLiveMetricsSchema,
  type adminMetricsResponseSchema,
} from "../../../shared/schemas/metrics";
import type { z } from "zod";
import type {
  MetricsScope,
  MetricsWindow,
  RuntimeLiveMetrics,
} from "../../../shared/types/metrics";

export interface RecordRuntimeTurnMetricInput {
  organizationId?: string;
  projectId?: string;
  provider: string;
  model?: string;
  outcome: "succeeded" | "busy" | "timeout" | "failed";
  errorCode?: string;
  durationMs: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export async function recordRuntimeTurnMetric(
  input: RecordRuntimeTurnMetricInput,
): Promise<void> {
  try {
    const settings = await getMonitorSettings();
    if (!settings.metricsEnabled) return;
    const db = getRootDatabase();
    await db.query(
      `INSERT INTO public.forgia_runtime_turn_metric (
        organization_id,
        project_id,
        provider,
        model,
        outcome,
        error_code,
        duration_ms,
        input_tokens,
        output_tokens,
        cache_read_tokens,
        cache_write_tokens
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        input.organizationId ?? null,
        input.projectId ?? null,
        input.provider.slice(0, 64),
        input.model ? input.model.slice(0, 120) : null,
        input.outcome,
        input.errorCode ? input.errorCode.slice(0, 64) : null,
        Math.max(0, Math.round(input.durationMs)),
        Math.max(0, Math.round(input.inputTokens ?? 0)),
        Math.max(0, Math.round(input.outputTokens ?? 0)),
        Math.max(0, Math.round(input.cacheReadTokens ?? 0)),
        Math.max(0, Math.round(input.cacheWriteTokens ?? 0)),
      ],
    );
  } catch {
    // Metrics persistence must never break or mask interview execution.
  }
}

async function fetchCoordinatorMetrics(): Promise<{
  available: boolean;
  error?: string;
  snapshot?: RuntimeLiveMetrics;
}> {
  const config = getConfig();
  if (!config.piCoordinatorUrl || !config.piTokenFile) {
    return { available: false, error: "runtime-not-configured" };
  }
  try {
    const token = (await readFile(config.piTokenFile, "utf8")).trim();
    if (token.length < 32) {
      return { available: false, error: "runtime-token-invalid" };
    }
    const response = await fetch(new URL("/metrics", config.piCoordinatorUrl), {
      headers: { authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) {
      return { available: false, error: `http-${response.status}` };
    }
    const payload: unknown = await response.json();
    const parsed = runtimeLiveMetricsSchema.safeParse(payload);
    if (!parsed.success) {
      return { available: false, error: "runtime-metrics-invalid" };
    }
    return { available: true, snapshot: parsed.data };
  } catch {
    return { available: false, error: "runtime-unreachable" };
  }
}

// Fixed UTC intervals include the partial buckets at both ends of a rolling window.
const windows = {
  "1h": ["1 hour", "5 minutes"],
  "24h": ["24 hours", "1 hour"],
  "7d": ["168 hours", "24 hours"],
  "30d": ["720 hours", "24 hours"],
} as const;

export async function readAdminMetrics(
  window: MetricsWindow,
  scope: MetricsScope,
  organizationId: string | null,
  includeRuntimeSnapshot: boolean,
): Promise<z.infer<typeof adminMetricsResponseSchema>> {
  const [lookback, step] = windows[window];
  const period = "created_at BETWEEN now() - $1::interval AND now()";
  const filter = scope === "company";
  const whereClause = filter
    ? period + " AND organization_id = $2::uuid"
    : period;
  const params = filter ? [lookback, organizationId] : [lookback];
  const seriesWhere = filter
    ? period + " AND organization_id = $3::uuid"
    : period;
  const seriesParams = filter
    ? [lookback, step, organizationId]
    : [lookback, step];

  // Do not hold a database connection while waiting for the coordinator.
  const [report, runtime] = await Promise.all([
    transaction(async (db) => {
      await db.query(
        "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY",
      );
      const seriesRes = await db.query(
        `WITH buckets AS (
      SELECT generate_series(
        date_bin($2::interval, now() - $1::interval, timestamptz 'epoch'),
        now(),
        $2::interval
      ) AS bucket
    ),
    agg AS (
      SELECT
        date_bin($2::interval, created_at, timestamptz 'epoch') AS bucket,
        count(*)::int AS total,
        count(*) FILTER (WHERE outcome = 'succeeded')::int AS succeeded,
        count(*) FILTER (WHERE outcome = 'busy')::int AS busy,
        count(*) FILTER (WHERE outcome = 'timeout')::int AS timeout,
        count(*) FILTER (WHERE outcome = 'failed')::int AS failed,
        coalesce(round(avg(duration_ms)), 0)::int AS avg_duration_ms,
        coalesce(round(percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)), 0)::int AS p95_duration_ms,
        coalesce(sum(input_tokens + output_tokens), 0)::bigint AS tokens
      FROM public.forgia_runtime_turn_metric
      WHERE ${seriesWhere}
      GROUP BY 1
    )
    SELECT
      b.bucket,
      coalesce(a.total, 0)::int AS total,
      coalesce(a.succeeded, 0)::int AS succeeded,
      coalesce(a.busy, 0)::int AS busy,
      coalesce(a.timeout, 0)::int AS timeout,
      coalesce(a.failed, 0)::int AS failed,
      coalesce(a.avg_duration_ms, 0)::int AS avg_duration_ms,
      coalesce(a.p95_duration_ms, 0)::int AS p95_duration_ms,
      coalesce(a.tokens, 0)::bigint AS tokens
    FROM buckets b
    LEFT JOIN agg a ON a.bucket = b.bucket
    ORDER BY b.bucket ASC`,
        seriesParams,
      );

      const summaryRes = await db.query(
        `SELECT
          count(*)::int AS total,
          count(*) FILTER (WHERE outcome = 'succeeded')::int AS succeeded,
          count(*) FILTER (WHERE outcome = 'busy')::int AS busy,
          count(*) FILTER (WHERE outcome = 'timeout')::int AS timeout,
          count(*) FILTER (WHERE outcome = 'failed')::int AS failed,
          coalesce(round(avg(duration_ms)), 0)::int AS avg_duration_ms,
          coalesce(round(percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)), 0)::int AS p95_duration_ms,
          coalesce(sum(input_tokens), 0)::bigint AS input_tokens,
          coalesce(sum(output_tokens), 0)::bigint AS output_tokens
        FROM public.forgia_runtime_turn_metric
        WHERE ${whereClause}`,
        params,
      );
      const providersRes = await db.query(
        `SELECT
          provider,
          coalesce(nullif(model, ''), 'default') AS model,
          count(*)::int AS total,
          count(*) FILTER (WHERE outcome = 'succeeded')::int AS succeeded,
          count(*) FILTER (WHERE outcome <> 'succeeded')::int AS failed,
          coalesce(round(avg(duration_ms)), 0)::int AS avg_duration_ms,
          coalesce(sum(input_tokens), 0)::bigint AS input_tokens,
          coalesce(sum(output_tokens), 0)::bigint AS output_tokens
        FROM public.forgia_runtime_turn_metric
        WHERE ${whereClause}
        GROUP BY provider, coalesce(nullif(model, ''), 'default')
        ORDER BY total DESC, provider ASC
        LIMIT 20`,
        params,
      );
      const errorsRes = await db.query(
        `SELECT
          coalesce(nullif(error_code, ''), outcome) AS code,
          count(*)::int AS count
        FROM public.forgia_runtime_turn_metric
        WHERE ${whereClause} AND outcome <> 'succeeded'
        GROUP BY 1
        ORDER BY count DESC, code ASC
        LIMIT 10`,
        params,
      );
      return { summaryRes, seriesRes, providersRes, errorsRes };
    }, getRootDatabase()),
    includeRuntimeSnapshot
      ? fetchCoordinatorMetrics()
      : Promise.resolve({ available: false }),
  ]);

  const { summaryRes, seriesRes, providersRes, errorsRes } = report;
  const s = summaryRes.rows[0] ?? {
    total: 0,
    succeeded: 0,
    busy: 0,
    timeout: 0,
    failed: 0,
    avg_duration_ms: 0,
    p95_duration_ms: 0,
    input_tokens: 0,
    output_tokens: 0,
  };
  const turnsTotal = Number(s.total ?? 0);
  const turnsSucceeded = Number(s.succeeded ?? 0);
  const successRatePercent =
    turnsTotal > 0
      ? Math.round((turnsSucceeded / turnsTotal) * 1000) / 10
      : 100;

  return {
    window,
    scope,
    generatedAt: new Date().toISOString(),
    summary: {
      turnsTotal,
      turnsSucceeded,
      turnsBusy: Number(s.busy ?? 0),
      turnsTimeout: Number(s.timeout ?? 0),
      turnsFailed: Number(s.failed ?? 0),
      successRatePercent,
      avgDurationMs: Number(s.avg_duration_ms ?? 0),
      p95DurationMs: Number(s.p95_duration_ms ?? 0),
      inputTokens: Number(s.input_tokens ?? 0),
      outputTokens: Number(s.output_tokens ?? 0),
    },
    series: seriesRes.rows.map((row) => ({
      bucket:
        row.bucket instanceof Date
          ? row.bucket.toISOString()
          : new Date(String(row.bucket)).toISOString(),
      total: Number(row.total ?? 0),
      succeeded: Number(row.succeeded ?? 0),
      busy: Number(row.busy ?? 0),
      timeout: Number(row.timeout ?? 0),
      failed: Number(row.failed ?? 0),
      avgDurationMs: Number(row.avg_duration_ms ?? 0),
      p95DurationMs: Number(row.p95_duration_ms ?? 0),
      tokens: Number(row.tokens ?? 0),
    })),
    providers: providersRes.rows.map((row) => ({
      provider: String(row.provider),
      model: String(row.model),
      total: Number(row.total ?? 0),
      succeeded: Number(row.succeeded ?? 0),
      failed: Number(row.failed ?? 0),
      avgDurationMs: Number(row.avg_duration_ms ?? 0),
      inputTokens: Number(row.input_tokens ?? 0),
      outputTokens: Number(row.output_tokens ?? 0),
    })),
    errors: errorsRes.rows.map((row) => ({
      code: String(row.code),
      count: Number(row.count ?? 0),
    })),
    runtime,
  };
}
