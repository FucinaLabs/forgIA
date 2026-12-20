import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import http from "node:http";
import { createBearerAuthorizer, readJson } from "./contract.ts";
import {
  attachAbortOnClose,
  checkRuntimeRoute,
  isAllowedRuntimePayload,
  isHealthRequest,
  isJsonPost,
  startRuntimeHttpServer,
  type JsonSender,
} from "./http-helpers.ts";
import {
  IMPL_MAX_INPUT,
  implStepInputSchema,
  type ImplStepInput,
  type ImplStreamEvent,
} from "./impl-contract.ts";
import {
  createSessionMaintenance,
  readDecryptedSessionFile,
  writeEncryptedSessionFile,
} from "./session-files.ts";
import {
  createSessionSecretReader,
  readSessionKeyConfig,
} from "./worker-helpers.ts";
import { runtimeFailureCodeSchema } from "../shared/schemas/ai-errors.ts";
import { RuntimeTurnError, sanitizeDiagnostic } from "./errors.ts";
import {
  probeImplWorkers,
  releaseImplSession,
  runImplStep,
} from "./impl-pool.ts";

const isAuthorized = await createBearerAuthorizer();
const stepTimeout = Number(process.env.FORGIA_IMPL_STEP_TIMEOUT_MS || 900_000);
if (
  !Number.isInteger(stepTimeout) ||
  stepTimeout < 5000 ||
  stepTimeout > 7_200_000
)
  throw new Error("impl-runtime-config-invalid");

const active = new Map<string, AbortController>();
const sessionsInUse = new Set<string>();
const sessionMaintenance = createSessionMaintenance(
  process.env.FORGIA_SESSIONS_DIR,
  sessionsInUse,
  releaseImplSession,
);

interface StreamChannel {
  backlog: ImplStreamEvent[];
  listeners: Set<(event: ImplStreamEvent) => void>;
  closed: boolean;
}
const streams = new Map<string, StreamChannel>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

function scheduleExpiry(stepId: string, delayMs: number) {
  const existing = timers.get(stepId);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    timers.delete(stepId);
    const channel = streams.get(stepId);
    if (channel && (channel.closed || channel.listeners.size === 0)) {
      streams.delete(stepId);
    }
  }, delayMs);
  timer.unref();
  timers.set(stepId, timer);
}

function publishStream(stepId: string, event: ImplStreamEvent) {
  let channel = streams.get(stepId);
  if (!channel) {
    channel = { backlog: [], listeners: new Set(), closed: false };
    streams.set(stepId, channel);
  }
  if (channel.backlog.length < 500) channel.backlog.push(event);
  for (const listener of channel.listeners) listener(event);
  const terminal = event.type === "done" || event.type === "error";
  if (terminal) channel.closed = true;
  scheduleExpiry(
    stepId,
    terminal ? 60_000 : Math.max(stepTimeout + 60_000, 120_000),
  );
}

function handleStreamSse(
  stepId: string,
  request: http.IncomingMessage,
  response: http.ServerResponse,
) {
  response.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-store",
    connection: "keep-alive",
  });
  const writeEvent = (event: ImplStreamEvent) => {
    if (!response.destroyed && response.writable)
      response.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  let channel = streams.get(stepId);
  if (!channel) {
    channel = { backlog: [], listeners: new Set(), closed: false };
    streams.set(stepId, channel);
    scheduleExpiry(stepId, Math.max(stepTimeout + 60_000, 120_000));
  } else {
    for (const event of channel.backlog) writeEvent(event);
  }
  if (channel.closed) {
    response.end();
    return;
  }
  const listener = (event: ImplStreamEvent) => {
    writeEvent(event);
    if (event.type === "done" || event.type === "error") {
      channel!.listeners.delete(listener);
      if (!response.destroyed) response.end();
    }
  };
  channel.listeners.add(listener);
  request.on("close", () => channel!.listeners.delete(listener));
}

function mapStepFailure(
  error: unknown,
  aborted: boolean,
  stepInput: ImplStepInput | undefined,
) {
  const known = runtimeFailureCodeSchema.safeParse(
    error instanceof Error ? error.message : undefined,
  );
  const failure = error instanceof RuntimeTurnError ? error.failure : undefined;
  const code = aborted
    ? "runtime-timeout"
    : (failure?.error ?? (known.success ? known.data : "worker-failed"));
  if (stepInput) {
    const detail = failure?.detail
      ? sanitizeDiagnostic(failure.detail, {
          apiKey: stepInput.apiKey,
          credential: stepInput.credential,
          baseUrl: stepInput.baseUrl,
        })
      : undefined;
    console.warn(
      JSON.stringify({
        event: "impl-step-failed",
        stepId: stepInput.stepId,
        implementationId: stepInput.implementationId,
        role: stepInput.role,
        provider: stepInput.provider,
        code,
        ...(detail ? { detail } : {}),
      }),
    );
    publishStream(stepInput.stepId, { type: "error", code });
  }
  const status =
    code === "runtime-timeout" ? 504 : code === "runtime-busy" ? 429 : 502;
  const publicError =
    code === "runtime-timeout"
      ? "runtime-timeout"
      : code === "runtime-busy"
        ? "runtime-busy"
        : "runtime-failed";
  return {
    status,
    body: {
      error: publicError,
      code,
      ...(failure?.providerStatus
        ? { providerStatus: failure.providerStatus }
        : {}),
    },
  };
}

async function persistEncryptedStepRecord(
  input: ImplStepInput,
  result: unknown,
): Promise<void> {
  const sessionsRoot = process.env.FORGIA_SESSIONS_DIR;
  if (!sessionsRoot) return;
  const sessionDir = join(sessionsRoot, input.sessionKey);
  const sessionFile = join(
    sessionDir,
    `${input.role}-epoch-${input.sessionEpoch}.jsonl`,
  );
  await mkdir(sessionDir, { recursive: true, mode: 0o700 });
  const secret = createSessionSecretReader();
  const keyOptions = readSessionKeyConfig();
  const existing = await readDecryptedSessionFile(
    sessionFile,
    secret,
    input.sessionKey,
    input.sessionEpoch,
    keyOptions,
  );
  const entry =
    JSON.stringify({
      stepId: input.stepId,
      role: input.role,
      cycle: input.cycle,
      at: new Date().toISOString(),
      result,
    }) + "\n";
  const next = existing
    ? Buffer.concat([existing, Buffer.from(entry, "utf8")])
    : Buffer.from(entry, "utf8");
  await writeEncryptedSessionFile(
    sessionFile,
    next,
    secret,
    input.sessionKey,
    input.sessionEpoch,
    keyOptions.keyId,
  );
}

async function handleStepPost(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  send: JsonSender,
) {
  if (!isJsonPost(request, send)) return;
  const controller = new AbortController();
  let stepInput: ImplStepInput | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  attachAbortOnClose(request, response, () => controller.abort());
  try {
    const parsed = implStepInputSchema.safeParse(
      await readJson(request, IMPL_MAX_INPUT),
    );
    if (!isAllowedRuntimePayload(parsed) || !parsed.success) {
      return send(400, { error: "input-invalid" });
    }
    stepInput = parsed.data;
    timer = setTimeout(
      () => controller.abort(),
      Math.min(stepInput.timeoutMs ?? stepTimeout, stepTimeout),
    );
    if (
      active.has(stepInput.stepId) ||
      streams.get(stepInput.stepId)?.closed ||
      sessionsInUse.has(stepInput.sessionKey) ||
      sessionMaintenance.isCleaning(stepInput.sessionKey)
    ) {
      return send(429, { error: "runtime-busy", code: "runtime-busy" });
    }
    sessionsInUse.add(stepInput.sessionKey);
    active.set(stepInput.stepId, controller);
    const result = await runImplStep(
      stepInput,
      controller.signal,
      () => undefined,
      (event) => publishStream(stepInput!.stepId, event),
    );
    await persistEncryptedStepRecord(stepInput, result).catch(() => undefined);
    publishStream(stepInput.stepId, { type: "done" });
    send(200, result);
  } catch (error) {
    const mapped = mapStepFailure(error, controller.signal.aborted, stepInput);
    send(mapped.status, mapped.body);
  } finally {
    if (timer) clearTimeout(timer);
    // A duplicate may have parsed the same ID without acquiring it.
    if (stepInput && active.get(stepInput.stepId) === controller) {
      active.delete(stepInput.stepId);
      sessionsInUse.delete(stepInput.sessionKey);
    }
  }
}

async function handleRequest(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  send: JsonSender,
) {
  if (!checkRuntimeRoute(request, isAuthorized, send)) return;
  if (isHealthRequest(request))
    return send(200, { status: "ok", activeSteps: active.size });
  if (request.method === "GET" && request.url === "/metrics") {
    const workers = await probeImplWorkers(AbortSignal.timeout(2000));
    return send(200, {
      collectedAt: new Date().toISOString(),
      activeSteps: active.size,
      workers,
    });
  }
  const streamMatch = request.url?.match(/^\/stream\/([a-f0-9-]{36})$/);
  if (request.method === "GET" && streamMatch)
    return handleStreamSse(streamMatch[1]!, request, response);
  const abortMatch = request.url?.match(/^\/abort\/([a-f0-9-]{36})$/);
  if (request.method === "POST" && abortMatch) {
    const controller = active.get(abortMatch[1]!);
    controller?.abort();
    return send(200, { aborted: Boolean(controller) });
  }
  if (await sessionMaintenance.handle(request, send)) return;
  if (request.method !== "POST" || request.url !== "/step")
    return send(404, { error: "not-found" });
  await handleStepPost(request, response, send);
}

startRuntimeHttpServer({
  port: Number(process.env.FORGIA_IMPL_COORDINATOR_PORT || 4321),
  requestTimeoutMs: stepTimeout,
  handleRequest,
  onShutdown: () => {
    for (const controller of active.values()) controller.abort();
  },
});
