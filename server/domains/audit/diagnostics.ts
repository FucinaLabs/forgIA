import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getContext } from "unctx";
import type { H3Event } from "h3";
import type pg from "pg";
import { encryptValue, decryptValue } from "../../lib/encryption";
import { getRootDatabase } from "../../lib/database";
import { failureCategory } from "./failure";
import {
  diagnosticErrorDetails,
  diagnosticInputDetails,
  diagnosticPath,
  diagnosticQuery,
  extractDatabaseError,
  sanitizeDiagnosticText,
} from "./request-diagnostics";
import type {
  DiagnosticDatabase,
  DiagnosticEntry,
  DiagnosticError,
  DiagnosticExternal,
  DiagnosticInput,
  DiagnosticKind,
  DiagnosticLogging,
  DiagnosticLoggingStatus,
  DiagnosticMissingContext,
  DiagnosticOmittedField,
  DiagnosticOperation,
  DiagnosticRequest,
  DiagnosticRuntime,
  DiagnosticSource,
  DiagnosticsPage,
  NormalizedDiagnostic,
} from "../../../shared/types/diagnostics";

interface DiagnosticAsyncContext {
  correlationId?: string;
  startedAt?: number;
  operation?: DiagnosticOperation;
  missingContextReason?: string;
}

export interface DiagnosticEventContext {
  correlationId: string;
  startedAt: number;
  operation: DiagnosticOperation;
  requestedOrganizationId?: string;
  actorId?: string;
  actorType?: DiagnosticRequest["actorType"];
  input?: DiagnosticInput;
}

const diagnosticAls = new AsyncLocalStorage<DiagnosticAsyncContext>();
const recordedErrors = new WeakSet<object>();

let cachedAppVersion: string | undefined;
function getAppVersion(): string {
  if (cachedAppVersion) return cachedAppVersion;
  try {
    const pkg = JSON.parse(
      readFileSync(resolve(process.cwd(), "package.json"), "utf8"),
    ) as { version?: unknown };
    if (typeof pkg.version === "string" && pkg.version) {
      cachedAppVersion = pkg.version;
      return cachedAppVersion;
    }
  } catch {
    /* Running inside bundled .output or test without cwd package.json. */
  }
  cachedAppVersion = process.env.npm_package_version || "0.1.0";
  return cachedAppVersion;
}

function getEnvironment(): "development" | "production" | "test" {
  if (process.env.VITEST || process.env.NODE_ENV === "test") return "test";
  if (process.env.NODE_ENV === "production") return "production";
  return "development";
}

export function markDiagnosticErrorRecorded(error: unknown) {
  if (error && typeof error === "object") {
    recordedErrors.add(error);
  }
}

export function isDiagnosticErrorRecorded(error: unknown): boolean {
  return Boolean(
    error && typeof error === "object" && recordedErrors.has(error),
  );
}

function getEventDiagnosticContext(
  event: H3Event | undefined,
): DiagnosticEventContext | undefined {
  if (!event) return undefined;
  return event.context.forgiaDiagnosticContext as
    DiagnosticEventContext | undefined;
}

export function setDiagnosticOperation(
  event: H3Event | undefined,
  patch: Partial<DiagnosticOperation> & {
    requestedOrganizationId?: string;
    actorId?: string;
    actorType?: DiagnosticRequest["actorType"];
    input?: DiagnosticInput;
  },
) {
  if (!event) return;
  let current = getEventDiagnosticContext(event);
  if (!current) {
    const requestId =
      typeof event.context.forgiaRequestId === "string"
        ? event.context.forgiaRequestId
        : randomUUID();
    current = {
      correlationId: requestId,
      startedAt: Date.now(),
      operation: { area: "http", name: "request" },
    };
    event.context.forgiaDiagnosticContext = current;
  }
  if (
    patch.area ||
    patch.name ||
    patch.step ||
    patch.targetType ||
    patch.targetId ||
    patch.durationMs !== undefined ||
    patch.attempt !== undefined
  ) {
    current.operation = {
      ...current.operation,
      ...(patch.area ? { area: patch.area } : {}),
      ...(patch.name ? { name: patch.name } : {}),
      ...(patch.step ? { step: patch.step } : {}),
      ...(patch.targetType ? { targetType: patch.targetType } : {}),
      ...(patch.targetId ? { targetId: patch.targetId } : {}),
      ...(patch.durationMs !== undefined
        ? { durationMs: patch.durationMs }
        : {}),
      ...(patch.attempt !== undefined ? { attempt: patch.attempt } : {}),
    };
  }
  if (patch.requestedOrganizationId) {
    current.requestedOrganizationId = patch.requestedOrganizationId;
  }
  if (patch.actorId) current.actorId = patch.actorId;
  if (patch.actorType) current.actorType = patch.actorType;
  if (patch.input) {
    const existing = current.input;
    current.input = {
      fields: { ...(existing?.fields || {}), ...patch.input.fields },
      ...(existing?.omitted?.length || patch.input.omitted?.length
        ? {
            omitted: [
              ...(existing?.omitted || []),
              ...(patch.input.omitted || []),
            ].slice(0, 24),
          }
        : {}),
    };
  }
}

export function setDiagnosticInput(
  event: H3Event | undefined,
  fields: Record<string, unknown>,
  extraOmitted: DiagnosticOmittedField[] = [],
) {
  if (!event) return;
  const details = diagnosticInputDetails(fields, extraOmitted);
  event.context.forgiaDiagnosticPayload = details.fields;
  setDiagnosticOperation(event, { input: details });
}

export function setActiveDiagnosticOperation(
  patch: Parameters<typeof setDiagnosticOperation>[1],
) {
  const event = getContext<{ event: H3Event }>("nitro-app").tryUse()?.event;
  if (event) setDiagnosticOperation(event, patch);
}

export async function runWithDiagnosticOperation<T>(
  operation: DiagnosticOperation,
  work: () => Promise<T>,
  options?: { correlationId?: string; missingContextReason?: string },
): Promise<T> {
  return diagnosticAls.run(
    {
      correlationId: options?.correlationId || randomUUID(),
      startedAt: Date.now(),
      operation,
      missingContextReason: options?.missingContextReason,
    },
    work,
  );
}

// Diagnostic writes are best effort and bounded: a broken database or error storm
// must not block request handling or consume the entire connection pool.
let pending = 0;
let windowStart = 0;
let windowCount = 0;
let lastDropNotice = 0;
let lastStorageFailureNotice = 0;
let droppedCount = 0;
let failedCount = 0;
let pendingDegradedDropped = 0;
let pendingDegradedFailed = 0;
let lastFailureAt: string | null = null;
let lastDroppedAt: string | null = null;
let lastErrorCategory: string | null = null;

function reportStorageFailure(error?: unknown) {
  failedCount++;
  pendingDegradedFailed++;
  lastFailureAt = new Date().toISOString();
  if (error !== undefined) {
    lastErrorCategory = failureCategory(error);
  }
  const now = Date.now();
  if (now - lastStorageFailureNotice < 60000) return;
  lastStorageFailureNotice = now;
  console.warn(JSON.stringify({ event: "diagnostic-storage-failed" }));
}

function getDiagnosticLoggingStatus(): DiagnosticLoggingStatus {
  return {
    droppedCount,
    failedCount,
    lastFailureAt,
    lastDroppedAt,
    lastErrorCategory,
  };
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

export async function cleanupDiagnostics(
  database: pg.Pool,
  retentionDays: number | null = 30,
) {
  if (retentionDays === null) {
    await database.query(`DELETE FROM public.forgia_diagnostic
      WHERE id < coalesce((SELECT id FROM public.forgia_diagnostic ORDER BY id DESC OFFSET 99999 LIMIT 1), 0)`);
    return;
  }
  await database.query(
    `DELETE FROM public.forgia_diagnostic
    WHERE created_at < now() - make_interval(days => $1)
       OR id < coalesce((SELECT id FROM public.forgia_diagnostic ORDER BY id DESC OFFSET 99999 LIMIT 1), 0)`,
    [retentionDays],
  );
}

export interface DiagnosticRecordInput {
  source: DiagnosticSource;
  kind?: DiagnosticKind;
  referenceId?: string;
  correlationId?: string;
  parentCorrelationId?: string;
  event: string;
  summary?: string;
  category?: string;
  operation?: Partial<DiagnosticOperation>;
  external?: DiagnosticExternal;
  database?: DiagnosticDatabase;
  error?: unknown;
  runtime?: DiagnosticRuntime;
  logging?: DiagnosticLogging;
  input?: {
    fields?: Record<string, unknown>;
    omitted?: DiagnosticOmittedField[];
  };
  missingContext?: DiagnosticMissingContext[];
  extraSecrets?: readonly string[];
  details?: Record<string, unknown>;
  organizationId?: string | null;
}

function buildDefaultSummary(input: {
  event: string;
  category: string;
  operation?: DiagnosticOperation;
  external?: DiagnosticExternal;
  database?: DiagnosticDatabase;
  error?: DiagnosticError;
  runtime?: DiagnosticRuntime;
}): string {
  const parts: string[] = [];
  const opLabel = input.operation
    ? `${input.operation.area}.${input.operation.name}`
    : input.event;
  parts.push(opLabel);
  if (input.external?.provider || input.external?.service) {
    const target = input.external.provider || input.external.service;
    parts.push(
      input.external.status
        ? `${target} HTTP ${input.external.status}`
        : `${target}`,
    );
  }
  if (input.database?.code) {
    parts.push(
      input.database.table
        ? `DB ${input.database.code} (${input.database.table})`
        : `DB ${input.database.code}`,
    );
  }
  if (input.runtime?.code) {
    parts.push(input.runtime.code);
  }
  if (input.category && input.category !== "unknown") {
    parts.push(`[${input.category}]`);
  }
  if (input.error?.message) {
    parts.push(`— ${input.error.message}`);
  } else if (input.error?.name && input.error.name !== "Error") {
    parts.push(`— ${input.error.name}`);
  }
  return sanitizeDiagnosticText(parts.join(" "), [], 240);
}

function buildRequestContext(
  event: H3Event | undefined,
  authenticatedOrganizationId: string | null,
  eventContext: DiagnosticEventContext | undefined,
  queryOmittedOut: DiagnosticOmittedField[],
): DiagnosticRequest | undefined {
  if (!event) return undefined;
  const route = event.context.matchedRoute?.path;
  const safeRoute =
    route && /^\/[a-zA-Z0-9_/:*.\[\]-]{1,200}$/.test(route) ? route : undefined;
  const method = [
    "GET",
    "HEAD",
    "POST",
    "PUT",
    "PATCH",
    "DELETE",
    "OPTIONS",
  ].includes(event.method || "")
    ? event.method
    : undefined;
  const path = diagnosticPath(safeRoute, event.path);
  const { query, omitted } = diagnosticQuery(event.path);
  queryOmittedOut.push(...omitted);
  const requestId =
    typeof event.context.forgiaRequestId === "string"
      ? event.context.forgiaRequestId
      : undefined;
  const contentTypeRaw = event.node?.req?.headers?.["content-type"];
  const contentType =
    typeof contentTypeRaw === "string"
      ? contentTypeRaw.split(";")[0]?.trim().slice(0, 80)
      : undefined;
  const contentLengthRaw = event.node?.req?.headers?.["content-length"];
  const contentLength =
    typeof contentLengthRaw === "string" && /^\d+$/.test(contentLengthRaw)
      ? Number(contentLengthRaw)
      : undefined;
  const organizationScope: DiagnosticRequest["organizationScope"] =
    authenticatedOrganizationId
      ? "authenticated"
      : eventContext?.requestedOrganizationId
        ? "pre-auth"
        : event.path?.startsWith("/api/auth/") ||
            event.path?.startsWith("/api/setup") ||
            event.path?.startsWith("/api/companies") ||
            event.path?.startsWith("/api/organizations")
          ? "installation"
          : "none";

  return {
    ...(method ? { method } : {}),
    ...(safeRoute ? { route: safeRoute } : {}),
    ...(path ? { path } : {}),
    ...(query ? { query } : {}),
    ...(requestId ? { requestId } : {}),
    organizationId: authenticatedOrganizationId,
    organizationScope,
    ...(authenticatedOrganizationId === null &&
    eventContext?.requestedOrganizationId
      ? { requestedOrganizationId: eventContext.requestedOrganizationId }
      : {}),
    ...(eventContext?.actorType
      ? { actorType: eventContext.actorType }
      : { actorType: "anonymous" }),
    ...(eventContext?.actorId ? { actorId: eventContext.actorId } : {}),
    ...(contentType ? { contentType } : {}),
    ...(contentLength !== undefined ? { contentLength } : {}),
  };
}

export function isDiagnosticsEnabled(): boolean {
  return (
    process.env.FORGIA_DIAGNOSTICS_ENABLED !== "false" &&
    process.env.NUXT_PUBLIC_DIAGNOSTICS_ENABLED !== "false"
  );
}

export function recordDiagnostic(entry: DiagnosticRecordInput) {
  if (!isDiagnosticsEnabled()) return;
  const now = Date.now();
  if (now - windowStart >= 60000) {
    windowStart = now;
    windowCount = 0;
  }
  if (pending >= 5 || windowCount >= 60) {
    droppedCount++;
    pendingDegradedDropped++;
    lastDroppedAt = new Date().toISOString();
    if (now - lastDropNotice >= 60000) {
      lastDropNotice = now;
      console.warn(JSON.stringify({ event: "diagnostic-storage-limited" }));
    }
    return;
  }
  pending++;
  windowCount++;

  if (entry.error !== undefined) {
    markDiagnosticErrorRecorded(entry.error);
  }

  let database: pg.Pool;
  let encrypted: Buffer;
  const event = getContext<{ event: H3Event }>("nitro-app").tryUse()?.event;
  const als = diagnosticAls.getStore();
  const eventCtx = getEventDiagnosticContext(event);

  const verifiedOrgId =
    entry.organizationId !== undefined
      ? entry.organizationId
      : event?.context.organizationMember === true &&
          typeof event?.context.diagnosticOrganizationId === "string"
        ? event.context.diagnosticOrganizationId
        : event?.context.organizationMember === true &&
            typeof event?.context.organization?.id === "string"
          ? event.context.organization.id
          : null;

  const extraSecrets = entry.extraSecrets || [];
  const queryOmitted: DiagnosticOmittedField[] = [];
  const request = buildRequestContext(
    event,
    verifiedOrgId,
    eventCtx,
    queryOmitted,
  );

  const errorDetails =
    entry.error !== undefined
      ? diagnosticErrorDetails(entry.error, extraSecrets)
      : undefined;
  const dbDetails =
    entry.database ??
    (entry.error !== undefined ? extractDatabaseError(entry.error) : undefined);

  const category =
    entry.category ||
    (entry.error !== undefined
      ? failureCategory(entry.error)
      : typeof entry.details?.reason === "string"
        ? entry.details.reason
        : "unknown");

  const startedAt = eventCtx?.startedAt ?? als?.startedAt;
  const operation: DiagnosticOperation | undefined =
    entry.operation || eventCtx?.operation || als?.operation
      ? {
          area:
            entry.operation?.area ||
            eventCtx?.operation?.area ||
            als?.operation?.area ||
            entry.source,
          name:
            entry.operation?.name ||
            eventCtx?.operation?.name ||
            als?.operation?.name ||
            entry.event,
          ...(entry.operation?.step ||
          eventCtx?.operation?.step ||
          als?.operation?.step
            ? {
                step:
                  entry.operation?.step ||
                  eventCtx?.operation?.step ||
                  als?.operation?.step,
              }
            : {}),
          ...(entry.operation?.targetType || eventCtx?.operation?.targetType
            ? {
                targetType:
                  entry.operation?.targetType ||
                  eventCtx?.operation?.targetType,
              }
            : {}),
          ...(entry.operation?.targetId || eventCtx?.operation?.targetId
            ? {
                targetId:
                  entry.operation?.targetId || eventCtx?.operation?.targetId,
              }
            : {}),
          ...(entry.operation?.attempt !== undefined
            ? { attempt: entry.operation.attempt }
            : {}),
          ...(entry.operation?.durationMs !== undefined
            ? { durationMs: entry.operation.durationMs }
            : startedAt !== undefined
              ? { durationMs: Math.max(0, now - startedAt) }
              : {}),
        }
      : undefined;

  const rawInputFields = {
    ...(eventCtx?.input?.fields || {}),
    ...(typeof event?.context.forgiaDiagnosticPayload === "object" &&
    event.context.forgiaDiagnosticPayload
      ? (event.context.forgiaDiagnosticPayload as Record<string, unknown>)
      : {}),
    ...(entry.input?.fields || {}),
  };
  const explicitOmitted = [
    ...(eventCtx?.input?.omitted || []),
    ...(entry.input?.omitted || []),
    ...queryOmitted,
  ];
  const inputDetails =
    Object.keys(rawInputFields).length || explicitOmitted.length
      ? diagnosticInputDetails(rawInputFields, explicitOmitted)
      : undefined;

  const missingContext: DiagnosticMissingContext[] = [
    ...(entry.missingContext || []),
  ];
  const hasMissing = (field: string) =>
    missingContext.some((item) => item.field === field);
  if (!request && !hasMissing("request")) {
    missingContext.push({
      field: "request",
      reason:
        als?.missingContextReason ||
        "Operazione eseguita fuori dal contesto di una richiesta HTTP.",
    });
  } else if (request && !request.route && !hasMissing("request.route")) {
    missingContext.push({
      field: "request.route",
      reason: "Nessuna route Nitro abbinata (errore in middleware o 404).",
    });
  }
  if (
    request &&
    request.organizationScope === "pre-auth" &&
    !hasMissing("organizationId")
  ) {
    missingContext.push({
      field: "organizationId",
      reason:
        "Organizzazione richiesta non attribuita: contesto pre-autenticazione o permesso non verificato.",
    });
  }
  if (errorDetails?.stackStatus === "no-stack" && !hasMissing("error.frames")) {
    missingContext.push({
      field: "error.frames",
      reason: "L'errore catturato non espone uno stack trace.",
    });
  } else if (
    errorDetails?.stackStatus === "app-frames-unavailable" &&
    !hasMissing("error.appFrames")
  ) {
    missingContext.push({
      field: "error.appFrames",
      reason:
        "Lo stack trace non contiene frame applicativi riconoscibili (solo runtime/dipendenze).",
    });
  }

  const requestId = request?.requestId;
  const correlationId =
    entry.correlationId || entry.referenceId || requestId || als?.correlationId;
  const parentCorrelationId =
    entry.parentCorrelationId ||
    (requestId && correlationId && correlationId !== requestId
      ? requestId
      : undefined);

  const kind: DiagnosticKind =
    entry.kind ?? (entry.event === "server-error" ? "unexpected" : "handled");

  const summary = entry.summary
    ? sanitizeDiagnosticText(entry.summary, extraSecrets, 240)
    : buildDefaultSummary({
        event: entry.event,
        category,
        operation,
        external: entry.external,
        database: dbDetails,
        error: errorDetails,
        runtime: entry.runtime,
      });

  const payload: Record<string, unknown> = {
    ...(entry.details || {}),
    schemaVersion: 2,
    kind,
    summary,
    category,
    ...(correlationId ? { correlationId } : {}),
    ...(parentCorrelationId ? { parentCorrelationId } : {}),
    appVersion: getAppVersion(),
    environment: getEnvironment(),
    ...(operation ? { operation } : {}),
    ...(request ? { request } : {}),
    ...(inputDetails ? { input: inputDetails } : {}),
    ...(entry.external ? { external: entry.external } : {}),
    ...(dbDetails ? { database: dbDetails } : {}),
    ...(errorDetails ? { error: errorDetails } : {}),
    ...(entry.runtime ? { runtime: entry.runtime } : {}),
    ...(entry.logging ? { logging: entry.logging } : {}),
    ...(missingContext.length ? { missingContext } : {}),
  };

  try {
    database = getRootDatabase();
    encrypted = encryptValue(
      JSON.stringify(payload),
      "diagnostic",
      diagnosticScope(verifiedOrgId),
    );
  } catch (err) {
    pending--;
    reportStorageFailure(err);
    return;
  }

  void database
    .query(
      "INSERT INTO public.forgia_diagnostic (source, reference_id, event, details_encrypted, organization_id) VALUES ($1, $2, $3, $4, $5)",
      [
        entry.source,
        entry.referenceId || correlationId || null,
        entry.event,
        encrypted,
        verifiedOrgId,
      ],
    )
    .then(() => {
      if (
        (pendingDegradedDropped > 0 || pendingDegradedFailed > 0) &&
        entry.event !== "diagnostic-logging-degraded" &&
        windowCount < 55 &&
        pending < 4
      ) {
        const droppedSnapshot = pendingDegradedDropped;
        const failedSnapshot = pendingDegradedFailed;
        pendingDegradedDropped = 0;
        pendingDegradedFailed = 0;
        recordDiagnostic({
          source: "server",
          kind: "logging-failed",
          event: "diagnostic-logging-degraded",
          category: "logging-failed",
          summary: `Alcuni eventi diagnostici precedenti non sono stati salvati (persi: ${droppedSnapshot}, falliti: ${failedSnapshot}).`,
          operation: { area: "diagnostics", name: "storage.recovery" },
          logging: {
            droppedCount: droppedSnapshot,
            failedCount: failedSnapshot,
            lastErrorCategory: lastErrorCategory || undefined,
          },
          organizationId: null,
        });
      }
    })
    .catch((err) => {
      reportStorageFailure(err);
    })
    .finally(() => {
      pending--;
    });
}

function normalizeLegacyDetails(
  row: {
    source: DiagnosticSource;
    referenceId: string | null;
    event: string;
    organizationId: string | null;
  },
  details: Record<string, unknown>,
): NormalizedDiagnostic {
  const missingContext: DiagnosticMissingContext[] = [
    {
      field: "schemaVersion",
      reason: "Evento registrato con formato diagnostico precedente (v1).",
    },
  ];
  const reason =
    typeof details.reason === "string"
      ? details.reason
      : typeof details.code === "string"
        ? details.code
        : "unknown";
  const method =
    typeof details.method === "string" ? details.method : undefined;
  const route = typeof details.route === "string" ? details.route : undefined;
  const path = typeof details.path === "string" ? details.path : undefined;
  const status =
    typeof details.status === "number"
      ? details.status
      : typeof details.providerStatus === "number"
        ? details.providerStatus
        : undefined;
  const errorType =
    typeof details.errorType === "string" ? details.errorType : undefined;
  const provider =
    typeof details.provider === "string" ? details.provider : undefined;
  const outcome =
    typeof details.outcome === "string" ? details.outcome : undefined;

  const legacyFrames = Array.isArray(details.frames)
    ? details.frames
        .filter((item): item is string => typeof item === "string")
        .map((location) => ({ location, origin: "app" as const }))
    : [];

  const legacyExceptions = Array.isArray(details.exceptions)
    ? details.exceptions
        .filter((item): item is { type?: string; message?: string } =>
          Boolean(item && typeof item === "object"),
        )
        .map((item) => ({
          name: typeof item.type === "string" ? item.type : "Error",
          ...(typeof item.message === "string"
            ? { message: item.message }
            : {}),
        }))
    : [];

  const legacyPayload =
    details.payload &&
    typeof details.payload === "object" &&
    !Array.isArray(details.payload)
      ? (details.payload as Record<string, string | number | boolean | null>)
      : undefined;

  const isUnexpected = row.event === "server-error";
  const kind: DiagnosticKind = isUnexpected ? "unexpected" : "handled";

  const summaryParts = [row.event];
  if (provider) summaryParts.push(provider);
  if (status) summaryParts.push(`HTTP ${status}`);
  if (method && (path || route))
    summaryParts.push(`${method} ${path || route}`);
  if (reason && reason !== "unknown") summaryParts.push(`[${reason}]`);
  if (legacyExceptions[0]?.message) {
    summaryParts.push(`— ${legacyExceptions[0].message}`);
  } else if (errorType && errorType !== "Error") {
    summaryParts.push(`— ${errorType}`);
  }

  return {
    schemaVersion: 1,
    kind,
    summary: summaryParts.join(" "),
    category: reason,
    ...(row.referenceId ? { correlationId: row.referenceId } : {}),
    operation: {
      area: row.source === "interview" ? "interview" : "server",
      name: row.event,
    },
    ...(method || route || path || row.referenceId || row.organizationId
      ? {
          request: {
            ...(method ? { method } : {}),
            ...(route ? { route } : {}),
            ...(path ? { path } : {}),
            ...(row.referenceId ? { requestId: row.referenceId } : {}),
            organizationId: row.organizationId,
            organizationScope: row.organizationId
              ? "authenticated"
              : "installation",
          },
        }
      : {}),
    ...(legacyPayload && Object.keys(legacyPayload).length
      ? { input: { fields: legacyPayload } }
      : {}),
    ...(provider || status || outcome
      ? {
          external: {
            ...(provider ? { provider } : {}),
            ...(status ? { status } : {}),
            ...(outcome ? { outcome } : {}),
          },
        }
      : {}),
    ...(errorType || legacyFrames.length || legacyExceptions.length
      ? {
          error: {
            name: legacyExceptions[0]?.name || errorType || "Error",
            ...(legacyExceptions[0]?.message
              ? { message: legacyExceptions[0].message }
              : {}),
            ...(status ? { statusCode: status } : {}),
            stackStatus: legacyFrames.length
              ? "captured"
              : "app-frames-unavailable",
            ...(legacyFrames.length ? { frames: legacyFrames } : {}),
            ...(legacyExceptions.length > 1
              ? { causes: legacyExceptions.slice(1) }
              : {}),
          },
        }
      : {}),
    ...(details.diagnostics || details.code || details.providerStatus
      ? {
          runtime: {
            ...(typeof details.code === "string" ? { code: details.code } : {}),
            ...(provider ? { provider } : {}),
            ...(typeof details.providerStatus === "number"
              ? { providerStatus: details.providerStatus }
              : {}),
            ...(details.diagnostics && typeof details.diagnostics === "object"
              ? (details.diagnostics as Record<string, unknown>)
              : {}),
          },
        }
      : {}),
    missingContext,
  };
}

function normalizeDiagnosticEntry(
  row: {
    source: DiagnosticSource;
    referenceId: string | null;
    event: string;
    organizationId: string | null;
  },
  details: Record<string, unknown>,
): NormalizedDiagnostic {
  if (details.schemaVersion === 2 && typeof details.kind === "string") {
    return {
      schemaVersion: 2,
      kind: details.kind as DiagnosticKind,
      summary:
        typeof details.summary === "string" ? details.summary : row.event,
      category:
        typeof details.category === "string" ? details.category : "unknown",
      ...(typeof details.correlationId === "string"
        ? { correlationId: details.correlationId }
        : {}),
      ...(typeof details.parentCorrelationId === "string"
        ? { parentCorrelationId: details.parentCorrelationId }
        : {}),
      ...(typeof details.appVersion === "string"
        ? { appVersion: details.appVersion }
        : {}),
      ...(typeof details.environment === "string"
        ? { environment: details.environment }
        : {}),
      ...(details.operation && typeof details.operation === "object"
        ? { operation: details.operation as DiagnosticOperation }
        : {}),
      ...(details.request && typeof details.request === "object"
        ? { request: details.request as DiagnosticRequest }
        : {}),
      ...(details.input && typeof details.input === "object"
        ? { input: details.input as DiagnosticInput }
        : {}),
      ...(details.external && typeof details.external === "object"
        ? { external: details.external as DiagnosticExternal }
        : {}),
      ...(details.database && typeof details.database === "object"
        ? { database: details.database as DiagnosticDatabase }
        : {}),
      ...(details.error && typeof details.error === "object"
        ? { error: details.error as DiagnosticError }
        : {}),
      ...(details.runtime && typeof details.runtime === "object"
        ? { runtime: details.runtime as DiagnosticRuntime }
        : {}),
      ...(details.logging && typeof details.logging === "object"
        ? { logging: details.logging as DiagnosticLogging }
        : {}),
      ...(Array.isArray(details.missingContext)
        ? {
            missingContext:
              details.missingContext as DiagnosticMissingContext[],
          }
        : {}),
    };
  }
  return normalizeLegacyDetails(row, details);
}

interface StoredDiagnostic {
  id: string;
  createdAt: string;
  source: DiagnosticSource;
  referenceId: string | null;
  event: string;
  organizationId: string | null;
  encrypted: Buffer;
}

function decodeDiagnosticRow(row: StoredDiagnostic): DiagnosticEntry {
  try {
    const details = JSON.parse(
      decryptValue(
        row.encrypted,
        "diagnostic",
        diagnosticScope(row.organizationId),
      ),
    ) as Record<string, unknown>;
    return {
      id: row.id,
      createdAt: row.createdAt,
      source: row.source,
      referenceId: row.referenceId,
      event: row.event,
      details,
      normalized: normalizeDiagnosticEntry(row, details),
    };
  } catch {
    return {
      id: row.id,
      createdAt: row.createdAt,
      source: row.source,
      referenceId: row.referenceId,
      event: row.event,
      details: {},
      normalized: {
        schemaVersion: 2,
        kind: "logging-failed",
        summary: `${row.event} — dettaglio diagnostico non decifrabile`,
        category: "unreadable-diagnostic",
        ...(row.referenceId ? { correlationId: row.referenceId } : {}),
        missingContext: [
          {
            field: "details",
            reason:
              "Il record diagnostico non può essere decifrato con la chiave corrente.",
          },
        ],
      },
    };
  }
}

export async function readDiagnostics(
  page: number,
  pageSize: number,
  search: string,
  organizationId: string | null,
  filters: {
    kind?: "all" | DiagnosticKind;
    source?: "all" | DiagnosticSource;
  } = {},
): Promise<DiagnosticsPage> {
  const database = getRootDatabase();
  const items: DiagnosticEntry[] = [];
  const term = search.toLowerCase();
  const kindFilter =
    filters.kind && filters.kind !== "all" ? filters.kind : null;
  const sourceFilter =
    filters.source && filters.source !== "all" ? filters.source : null;
  const loggingStatus = getDiagnosticLoggingStatus();

  if (!term && !kindFilter) {
    const count = await database.query<{ total: number }>(
      "SELECT count(*)::int AS total FROM public.forgia_diagnostic WHERE ($1::uuid IS NULL OR organization_id=$1) AND ($2::text IS NULL OR source=$2)",
      [organizationId, sourceFilter],
    );
    const pageRows = await database.query<StoredDiagnostic>(
      `SELECT id::text, created_at AS "createdAt", source, reference_id::text AS "referenceId", event,
        organization_id::text AS "organizationId", details_encrypted AS encrypted
       FROM public.forgia_diagnostic WHERE ($1::uuid IS NULL OR organization_id=$1) AND ($2::text IS NULL OR source=$2)
       ORDER BY created_at DESC, id DESC LIMIT $3 OFFSET $4`,
      [organizationId, sourceFilter, pageSize, (page - 1) * pageSize],
    );
    const pageItems = pageRows.rows.map(decodeDiagnosticRow);
    const total = count.rows[0]?.total ?? 0;
    return {
      items: pageItems,
      total,
      page,
      pageSize,
      hasMore: page * pageSize < total,
      loggingStatus,
    };
  }

  let total = 0;
  let before: { createdAt: string; id: string } | null = null;
  while (true) {
    const batch: pg.QueryResult<StoredDiagnostic> =
      await database.query<StoredDiagnostic>(
        `SELECT id::text, created_at AS "createdAt", source, reference_id::text AS "referenceId", event,
        organization_id::text AS "organizationId", details_encrypted AS encrypted
       FROM public.forgia_diagnostic
       WHERE ($1::uuid IS NULL OR organization_id=$1) AND ($2::text IS NULL OR source=$2)
         AND (
           $3::timestamptz IS NULL
           OR created_at < $3::timestamptz
           OR (created_at = $3::timestamptz AND id < $4::bigint)
         )
       ORDER BY created_at DESC, id DESC LIMIT 500`,
        [
          organizationId,
          sourceFilter,
          before?.createdAt ?? null,
          before?.id ?? null,
        ],
      );
    for (const row of batch.rows) {
      const entry = decodeDiagnosticRow(row);
      const { details, normalized } = entry;
      if (kindFilter && normalized.kind !== kindFilter) continue;
      if (
        term &&
        !`${row.referenceId || ""} ${row.event} ${row.source} ${JSON.stringify(details)} ${JSON.stringify(normalized)}`
          .toLowerCase()
          .includes(term)
      )
        continue;
      if (total >= (page - 1) * pageSize && items.length < pageSize)
        items.push(entry);
      total++;
    }
    if (batch.rows.length < 500) break;
    const last = batch.rows[batch.rows.length - 1];
    if (!last) break;
    before = { createdAt: last.createdAt, id: last.id };
  }
  return {
    items,
    total,
    page,
    pageSize,
    hasMore: page * pageSize < total,
    loggingStatus,
  };
}
