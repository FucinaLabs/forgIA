import { readFile } from "node:fs/promises";
import { getConfig } from "../../lib/config";
import { getRootDatabase } from "../../lib/database";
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

let lastPruneAt = 0;
const PRUNE_INTERVAL_MS = 6 * 60 * 60 * 1000;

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
    const now = Date.now();
    if (
      settings.metricsRetentionDays !== null &&
      now - lastPruneAt > PRUNE_INTERVAL_MS
    ) {
      lastPruneAt = now;
      await db.query(
        "DELETE FROM public.forgia_runtime_turn_metric WHERE created_at < now() - make_interval(days => $1)",
        [settings.metricsRetentionDays],
      );
    }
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

function windowSpec(window: MetricsWindow) {
  switch (window) {
    case "1h":
      return {
        lookbackSql: "1 hour",
        stepSql: "5 minutes",
        truncUnit: "minute",
        bucketExpr:
          "to_timestamp(floor(extract(epoch from created_at) / 300) * 300)",
        seriesStartExpr:
          "to_timestamp(floor(extract(epoch from (now() - interval '55 minutes')) / 300) * 300)",
        seriesEndExpr:
          "to_timestamp(floor(extract(epoch from now()) / 300) * 300)",
      };
    case "24h":
      return {
        lookbackSql: "24 hours",
        stepSql: "1 hour",
        truncUnit: "hour",
        bucketExpr: "date_trunc('hour', created_at)",
        seriesStartExpr: "date_trunc('hour', now() - interval '23 hours')",
        seriesEndExpr: "date_trunc('hour', now())",
      };
    case "7d":
      return {
        lookbackSql: "7 days",
        stepSql: "1 day",
        truncUnit: "day",
        bucketExpr: "date_trunc('day', created_at)",
        seriesStartExpr: "date_trunc('day', now() - interval '6 days')",
        seriesEndExpr: "date_trunc('day', now())",
      };
    case "30d":
      return {
        lookbackSql: "30 days",
        stepSql: "1 day",
        truncUnit: "day",
        bucketExpr: "date_trunc('day', created_at)",
        seriesStartExpr: "date_trunc('day', now() - interval '29 days')",
        seriesEndExpr: "date_trunc('day', now())",
      };
  }
}

export async function readAdminMetrics(
  window: MetricsWindow,
  scope: MetricsScope,
  organizationId: string | null,
  includeRuntimeSnapshot: boolean,
): Promise<z.infer<typeof adminMetricsResponseSchema>> {
  const db = getRootDatabase();
  const spec = windowSpec(window);
  const filterByOrg = scope === "company";
  const whereClause = filterByOrg
    ? "created_at >= now() - $1::interval AND organization_id = $2::uuid"
    : "created_at >= now() - $1::interval";
  const params = filterByOrg
    ? [spec.lookbackSql, organizationId]
    : [spec.lookbackSql];

  const seriesWhere = filterByOrg
    ? "created_at >= now() - $1::interval AND organization_id = $3::uuid"
    : "created_at >= now() - $1::interval";
  const seriesParams = filterByOrg
    ? [spec.lookbackSql, spec.stepSql, organizationId]
    : [spec.lookbackSql, spec.stepSql];

  const seriesPromise = db.query(
    `WITH buckets AS (
      SELECT generate_series(
        ${spec.seriesStartExpr},
        ${spec.seriesEndExpr},
        $2::interval
      ) AS bucket
    ),
    agg AS (
      SELECT
        ${spec.bucketExpr} AS bucket,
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
      b.bucket AT TIME ZONE 'UTC' AS bucket,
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

  const [summaryRes, seriesRes, providersRes, errorsRes, runtime] =
    await Promise.all([
      db.query(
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
      ),
      seriesPromise,
      db.query(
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
      ),
      db.query(
        `SELECT
          coalesce(nullif(error_code, ''), outcome) AS code,
          count(*)::int AS count
        FROM public.forgia_runtime_turn_metric
        WHERE ${whereClause} AND outcome <> 'succeeded'
        GROUP BY 1
        ORDER BY count DESC, code ASC
        LIMIT 10`,
        params,
      ),
      includeRuntimeSnapshot
        ? fetchCoordinatorMetrics()
        : Promise.resolve({ available: false }),
    ]);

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
          : new Date(String(row.bucket) + "Z").toISOString(),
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
