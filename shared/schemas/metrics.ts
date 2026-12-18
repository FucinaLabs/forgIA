import { z } from "zod";

export const metricsWindowSchema = z.enum(["1h", "24h", "7d", "30d"]);
export const metricsScopeSchema = z.enum(["company", "installation"]);

const workerHealthSnapshotSchema = z.strictObject({
  address: z.string(),
  status: z.enum(["ok", "unreachable"]),
  busy: z.boolean(),
  stage: z.string().optional(),
  turnDurationMs: z.number().int().min(0).optional(),
  uptimeSeconds: z.number().int().min(0).optional(),
  turnsCompleted: z.number().int().min(0).optional(),
  turnsFailed: z.number().int().min(0).optional(),
  maxToolCalls: z.number().int().min(0).optional(),
  memory: z
    .strictObject({
      rssBytes: z.number().int().min(0),
      heapUsedBytes: z.number().int().min(0),
    })
    .optional(),
});

export const runtimeLiveMetricsSchema = z.strictObject({
  collectedAt: z.string(),
  startedAt: z.string(),
  uptimeSeconds: z.number().int().min(0),
  config: z.strictObject({
    concurrency: z.number().int().min(1),
    queueLimit: z.number().int().min(0),
    queueTimeoutMs: z.number().int().min(0),
    timeoutMs: z.number().int().min(0),
    fixtureMode: z.boolean().optional(),
  }),
  live: z.strictObject({
    activeTurns: z.number().int().min(0),
    queuedTurns: z.number().int().min(0),
    readingTurns: z.number().int().min(0),
    maxQueueDepth: z.number().int().min(0),
  }),
  counters: z.strictObject({
    turnsTotal: z.number().int().min(0),
    turnsSucceeded: z.number().int().min(0),
    turnsFailed: z.number().int().min(0),
    turnsTimeout: z.number().int().min(0),
    turnsBusy: z.number().int().min(0),
    turnsAborted: z.number().int().min(0),
    queueRejectedFull: z.number().int().min(0),
    queueTimedOut: z.number().int().min(0),
  }),
  memory: z.strictObject({
    rssBytes: z.number().int().min(0),
    heapUsedBytes: z.number().int().min(0),
    heapTotalBytes: z.number().int().min(0),
  }),
  workers: z.array(workerHealthSnapshotSchema),
});

export const metricsBucketSchema = z.strictObject({
  bucket: z.string(),
  total: z.number().int().min(0),
  succeeded: z.number().int().min(0),
  busy: z.number().int().min(0),
  timeout: z.number().int().min(0),
  failed: z.number().int().min(0),
  avgDurationMs: z.number().int().min(0),
  p95DurationMs: z.number().int().min(0),
  tokens: z.number().int().min(0),
});

const metricsBreakdownRowSchema = z.strictObject({
  provider: z.string(),
  model: z.string(),
  total: z.number().int().min(0),
  succeeded: z.number().int().min(0),
  failed: z.number().int().min(0),
  avgDurationMs: z.number().int().min(0),
  inputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
});

const metricsErrorRowSchema = z.strictObject({
  code: z.string(),
  count: z.number().int().min(0),
});

export const adminMetricsResponseSchema = z.strictObject({
  window: metricsWindowSchema,
  scope: metricsScopeSchema,
  generatedAt: z.string(),
  summary: z.strictObject({
    turnsTotal: z.number().int().min(0),
    turnsSucceeded: z.number().int().min(0),
    turnsBusy: z.number().int().min(0),
    turnsTimeout: z.number().int().min(0),
    turnsFailed: z.number().int().min(0),
    successRatePercent: z.number().min(0).max(100),
    avgDurationMs: z.number().int().min(0),
    p95DurationMs: z.number().int().min(0),
    inputTokens: z.number().int().min(0),
    outputTokens: z.number().int().min(0),
  }),
  series: z.array(metricsBucketSchema),
  providers: z.array(metricsBreakdownRowSchema),
  errors: z.array(metricsErrorRowSchema),
  runtime: z.strictObject({
    available: z.boolean(),
    error: z.string().optional(),
    snapshot: runtimeLiveMetricsSchema.optional(),
  }),
});
