import { createAuthService } from "./auth.ts";
import http from "node:http";
import { createSessionMaintenance } from "./session-files.ts";
import {
  createBearerAuthorizer,
  interviewInput,
  readJson,
  type InterviewInput,
  type RuntimeStreamEvent,
} from "./contract.ts";
import { runtimeFailureCodeSchema } from "../shared/schemas/ai-errors.ts";
import { RuntimeTurnError, sanitizeDiagnostic } from "./errors.ts";
import {
  runInterview,
  cleanAbandoned,
  releaseSession,
  probeWorkers,
} from "./pool.ts";

const isAuthorized = await createBearerAuthorizer();
interface QueuedTurn {
  controller: AbortController;
  jobId?: string;
  settle: (outcome: "acquired" | "busy" | "aborted") => void;
}
interface StreamChannel {
  backlog: RuntimeStreamEvent[];
  listeners: Set<(event: RuntimeStreamEvent) => void>;
  closed: boolean;
}
const active = new Set<AbortController>();
const sessionsInUse = new Set<string>();
const sessionMaintenance = createSessionMaintenance(
  process.env.FORGIA_SESSIONS_DIR,
  sessionsInUse,
  releaseSession,
);
const reading = new Set<AbortController>();
const queue: QueuedTurn[] = [];
const stages = new Map<string, string>();
const streams = new Map<string, StreamChannel>();
const metrics = {
  startedAt: new Date().toISOString(),
  turnsTotal: 0,
  turnsSucceeded: 0,
  turnsFailed: 0,
  turnsTimeout: 0,
  turnsBusy: 0,
  turnsAborted: 0,
  queueRejectedFull: 0,
  queueTimedOut: 0,
  maxQueueDepth: 0,
};
const authService = createAuthService();
const concurrency = Number(
  process.env.FORGIA_AI_WORKERS || process.env.FORGIA_PI_CONCURRENCY || 2,
);
const rawQueueLimit = process.env.FORGIA_AI_QUEUE_LIMIT?.trim();
const queueLimit = Number(rawQueueLimit ? rawQueueLimit : 4);
const rawQueueTimeout = process.env.FORGIA_AI_QUEUE_TIMEOUT_MS?.trim();
const queueTimeout = Number(rawQueueTimeout ? rawQueueTimeout : 20000);
const timeout = Number(process.env.FORGIA_PI_TIMEOUT_MS || 180000);
if (
  !Number.isInteger(concurrency) ||
  concurrency < 1 ||
  concurrency > 100 ||
  !Number.isInteger(queueLimit) ||
  queueLimit < 0 ||
  queueLimit > 20 ||
  !Number.isInteger(queueTimeout) ||
  queueTimeout < 500 ||
  queueTimeout > 120000 ||
  !Number.isInteger(timeout) ||
  timeout < 1000 ||
  timeout > 600000
)
  throw new Error("runtime-config-invalid");

const STREAM_IDLE_TTL_MS = Math.max(timeout + 60000, 120000);
const streamExpiryTimers = new Map<string, ReturnType<typeof setTimeout>>();

function scheduleStreamExpiry(jobId: string, delayMs: number) {
  const existing = streamExpiryTimers.get(jobId);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    streamExpiryTimers.delete(jobId);
    const channel = streams.get(jobId);
    if (channel && (channel.closed || channel.listeners.size === 0)) {
      streams.delete(jobId);
      stages.delete(jobId);
    }
  }, delayMs);
  timer.unref();
  streamExpiryTimers.set(jobId, timer);
}

function publishStream(jobId: string | undefined, event: RuntimeStreamEvent) {
  if (!jobId) return;
  if (event.type === "stage") stages.set(jobId, event.stage);
  let channel = streams.get(jobId);
  if (!channel) {
    channel = { backlog: [], listeners: new Set(), closed: false };
    streams.set(jobId, channel);
  }
  if (channel.backlog.length < 500) channel.backlog.push(event);
  for (const listener of channel.listeners) listener(event);
  if (event.type === "done" || event.type === "error") {
    channel.closed = true;
    scheduleStreamExpiry(jobId, 60000);
  } else {
    scheduleStreamExpiry(jobId, STREAM_IDLE_TTL_MS);
  }
}

const MAX_STREAM_CHANNELS = 1000;

function ensureStreamChannel(jobId: string): StreamChannel {
  let channel = streams.get(jobId);
  if (channel) return channel;
  if (streams.size >= MAX_STREAM_CHANNELS) {
    for (const [candidateId, candidate] of streams) {
      if (candidate.closed || candidate.listeners.size === 0) {
        streams.delete(candidateId);
        stages.delete(candidateId);
        const timer = streamExpiryTimers.get(candidateId);
        if (timer) {
          clearTimeout(timer);
          streamExpiryTimers.delete(candidateId);
        }
        if (streams.size < MAX_STREAM_CHANNELS) break;
      }
    }
  }
  channel = { backlog: [], listeners: new Set(), closed: false };
  streams.set(jobId, channel);
  return channel;
}

function handleStreamSse(
  jobId: string,
  request: http.IncomingMessage,
  response: http.ServerResponse,
) {
  response.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-store",
    connection: "keep-alive",
  });
  const writeEvent = (event: RuntimeStreamEvent) => {
    if (!response.destroyed && response.writable)
      response.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  const existed = streams.has(jobId);
  const channel = ensureStreamChannel(jobId);
  if (!existed) {
    scheduleStreamExpiry(jobId, STREAM_IDLE_TTL_MS);
    const queueIndex = queue.findIndex((entry) => entry.jobId === jobId);
    if (queueIndex !== -1)
      writeEvent({
        type: "stage",
        stage: "queued",
        queuePosition: queueIndex + 1,
        queueLength: queue.length,
      });
    else {
      const stage = stages.get(jobId);
      if (stage === "preparing" || stage === "starting" || stage === "thinking")
        writeEvent({ type: "stage", stage });
    }
  } else {
    for (const event of channel.backlog) writeEvent(event);
  }
  if (channel.closed) {
    response.end();
    return;
  }
  const listener = (event: RuntimeStreamEvent) => {
    writeEvent(event);
    if (event.type === "done" || event.type === "error") {
      channel.listeners.delete(listener);
      if (!response.destroyed) response.end();
    }
  };
  channel.listeners.add(listener);
  request.on("close", () => {
    channel.listeners.delete(listener);
    if (!channel.closed && channel.listeners.size === 0) {
      scheduleStreamExpiry(jobId, STREAM_IDLE_TTL_MS);
    }
  });
}

function pumpQueue() {
  while (active.size < concurrency && queue.length > 0) {
    const next = queue.shift()!;
    if (next.controller.signal.aborted) continue;
    active.add(next.controller);
    publishStream(next.jobId, { type: "stage", stage: "preparing" });
    next.settle("acquired");
  }
}

function acquireTurnSlot(
  controller: AbortController,
  jobId?: string,
): Promise<"acquired" | "busy" | "aborted"> {
  if (controller.signal.aborted) return Promise.resolve("aborted");
  if (active.size < concurrency && queue.length === 0) {
    active.add(controller);
    return Promise.resolve("acquired");
  }
  if (queue.length >= queueLimit) {
    metrics.queueRejectedFull += 1;
    return Promise.resolve("busy");
  }
  publishStream(jobId, {
    type: "stage",
    stage: "queued",
    queuePosition: queue.length + 1,
    queueLength: queue.length + 1,
  });
  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome: "acquired" | "busy" | "aborted") => {
      if (settled) return;
      settled = true;
      clearTimeout(queueTimer);
      controller.signal.removeEventListener("abort", onAbort);
      resolve(outcome);
    };
    const entry: QueuedTurn = { controller, jobId, settle: finish };
    const removeFromQueue = () => {
      const index = queue.indexOf(entry);
      if (index !== -1) queue.splice(index, 1);
    };
    const onAbort = () => {
      removeFromQueue();
      finish("aborted");
    };
    const waitLimit = Math.min(queueTimeout, Math.max(250, timeout - 250));
    const queueTimer = setTimeout(() => {
      removeFromQueue();
      metrics.queueTimedOut += 1;
      finish("busy");
    }, waitLimit);
    queue.push(entry);
    if (queue.length > metrics.maxQueueDepth)
      metrics.maxQueueDepth = queue.length;
    controller.signal.addEventListener("abort", onAbort, { once: true });
    pumpQueue();
  });
}

await cleanAbandoned();
async function handleRequest(
  request: http.IncomingMessage,
  response: http.ServerResponse,
) {
  const send = (status: number, body: unknown) => {
    if (response.destroyed) return;
    response.writeHead(status, {
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    response.end(JSON.stringify(body));
  };
  if (!isAuthorized(request.headers.authorization)) {
    send(401, { error: "unauthorized" });
    return;
  }
  if (request.method === "GET" && request.url === "/health") {
    send(200, { status: "ok" });
    return;
  }
  if (request.method === "GET" && request.url === "/metrics") {
    const memory = process.memoryUsage();
    const workers = await probeWorkers(AbortSignal.timeout(1500));
    send(200, {
      collectedAt: new Date().toISOString(),
      startedAt: metrics.startedAt,
      uptimeSeconds: Math.floor(process.uptime()),
      config: {
        concurrency,
        queueLimit,
        queueTimeoutMs: queueTimeout,
        timeoutMs: timeout,
        fixtureMode: process.env.FORGIA_PI_FIXTURE === "1",
      },
      live: {
        activeTurns: active.size,
        queuedTurns: queue.length,
        readingTurns: reading.size,
        maxQueueDepth: metrics.maxQueueDepth,
      },
      counters: {
        turnsTotal: metrics.turnsTotal,
        turnsSucceeded: metrics.turnsSucceeded,
        turnsFailed: metrics.turnsFailed,
        turnsTimeout: metrics.turnsTimeout,
        turnsBusy: metrics.turnsBusy,
        turnsAborted: metrics.turnsAborted,
        queueRejectedFull: metrics.queueRejectedFull,
        queueTimedOut: metrics.queueTimedOut,
      },
      memory: {
        rssBytes: memory.rss,
        heapUsedBytes: memory.heapUsed,
        heapTotalBytes: memory.heapTotal,
      },
      workers,
    });
    return;
  }
  const job = request.url?.match(/^\/progress\/([a-f0-9-]{36})$/);
  if (request.method === "GET" && job) {
    const jobId = job[1]!;
    const queueIndex = queue.findIndex((entry) => entry.jobId === jobId);
    if (queueIndex !== -1) {
      send(200, {
        stage: "queued",
        queuePosition: queueIndex + 1,
        queueLength: queue.length,
      });
      return;
    }
    send(200, { stage: stages.get(jobId) || "preparing" });
    return;
  }
  const streamJob = request.url?.match(/^\/stream\/([a-f0-9-]{36})$/);
  if (request.method === "GET" && streamJob) {
    handleStreamSse(streamJob[1]!, request, response);
    return;
  }
  if (await sessionMaintenance.handle(request, send)) return;
  if (request.method === "POST" && request.url === "/auth") {
    try {
      send(200, await authService.request(await readJson(request, 96 * 1024)));
    } catch {
      send(502, { error: "auth-failed" });
    }
    return;
  }
  if (request.method !== "POST" || request.url !== "/interview-turn") {
    send(404, { error: "not-found" });
    return;
  }
  if (active.size + reading.size + queue.length >= concurrency + queueLimit) {
    metrics.turnsTotal += 1;
    metrics.turnsBusy += 1;
    metrics.queueRejectedFull += 1;
    send(429, { error: "runtime-busy", code: "runtime-busy" });
    return;
  }
  const controller = new AbortController();
  reading.add(controller);
  const timer = setTimeout(() => controller.abort(), timeout);
  let clientClosed = false;
  request.on("aborted", () => {
    clientClosed = true;
    controller.abort();
  });
  response.on("close", () => {
    if (!response.writableEnded) {
      clientClosed = true;
      controller.abort();
    }
  });
  let turn: InterviewInput | undefined;
  let ranTurn = false;
  let reservedSession = false;
  try {
    if (!request.headers["content-type"]?.startsWith("application/json")) {
      send(415, { error: "json-required" });
      return;
    }
    const parsed = interviewInput.safeParse(await readJson(request));
    if (
      !parsed.success ||
      (parsed.data.provider === "fixture" &&
        process.env.FORGIA_PI_FIXTURE !== "1")
    ) {
      send(400, { error: "input-invalid" });
      return;
    }
    turn = parsed.data;
    metrics.turnsTotal += 1;
    if (turn.sessionKey) {
      if (
        sessionsInUse.has(turn.sessionKey) ||
        sessionMaintenance.isCleaning(turn.sessionKey)
      )
        throw new Error("runtime-busy");
      sessionsInUse.add(turn.sessionKey);
      reservedSession = true;
    }
    reading.delete(controller);
    const slot = await acquireTurnSlot(controller, parsed.data.jobId);
    if (slot === "aborted") {
      metrics.turnsAborted += 1;
      if (!clientClosed && !response.destroyed) throw new Error("runtime-busy");
      return;
    }
    if (slot === "busy") throw new Error("runtime-busy");
    ranTurn = true;
    const started = Date.now();
    try {
      const result = await runInterview(
        parsed.data,
        controller.signal,
        (stage) => {
          if (parsed.data.jobId) stages.set(parsed.data.jobId, stage);
        },
        (event) => {
          publishStream(parsed.data.jobId, event);
        },
      );
      metrics.turnsSucceeded += 1;
      publishStream(parsed.data.jobId, { type: "done" });
      send(200, result);
    } finally {
      console.info(
        JSON.stringify({
          event: "interview-turn",
          jobId: parsed.data.jobId,
          durationMs: Date.now() - started,
          aborted: controller.signal.aborted,
        }),
      );
    }
  } catch (error) {
    const known = runtimeFailureCodeSchema.safeParse(
      error instanceof Error ? error.message : undefined,
    );
    const failure =
      error instanceof RuntimeTurnError ? error.failure : undefined;
    const code = controller.signal.aborted
      ? "runtime-timeout"
      : (failure?.error ?? (known.success ? known.data : "worker-failed"));
    if (code === "runtime-timeout") metrics.turnsTimeout += 1;
    else if (code === "runtime-busy") metrics.turnsBusy += 1;
    else metrics.turnsFailed += 1;
    const detail = failure?.detail
      ? sanitizeDiagnostic(failure.detail, turn)
      : undefined;
    console.warn(
      JSON.stringify({
        event: "interview-turn-failed",
        jobId: turn?.jobId,
        provider: turn?.provider,
        ...(turn?.model ? { model: sanitizeDiagnostic(turn.model) } : {}),
        code,
        ...(failure?.providerStatus
          ? { providerStatus: failure.providerStatus }
          : {}),
        ...(detail ? { detail } : {}),
        ...(failure?.diagnostics ? { diagnostics: failure.diagnostics } : {}),
      }),
    );
    // Keep provider diagnostics in the operator log. Only fixed codes leave the runtime.
    publishStream(turn?.jobId, { type: "error", code });
    send(
      code === "runtime-timeout" ? 504 : code === "runtime-busy" ? 429 : 502,
      {
        error:
          code === "runtime-timeout"
            ? "runtime-timeout"
            : code === "runtime-busy"
              ? "runtime-busy"
              : "runtime-failed",
        code,
        ...(failure?.providerStatus
          ? { providerStatus: failure.providerStatus }
          : {}),
        ...(failure?.diagnostics ? { diagnostics: failure.diagnostics } : {}),
      },
    );
  } finally {
    clearTimeout(timer);
    reading.delete(controller);
    if (reservedSession && turn?.sessionKey)
      sessionsInUse.delete(turn.sessionKey);
    if (turn?.jobId) {
      const key = turn.jobId;
      if (ranTurn) {
        const expiry = setTimeout(() => stages.delete(key), 60000);
        expiry.unref();
      } else stages.delete(key);
    }
    if (active.delete(controller)) pumpQueue();
  }
}
const server = http.createServer((request, response) => {
  handleRequest(request, response).catch(() => {
    if (!response.headersSent && !response.destroyed) {
      response.writeHead(500, {
        "content-type": "application/json",
        "cache-control": "no-store",
      });
      response.end(JSON.stringify({ error: "runtime-failed" }));
    }
  });
});
server.requestTimeout = timeout;
server.headersTimeout = 10000;
server.listen(4319, "0.0.0.0");
process.on("SIGTERM", () => {
  authService.stop();
  for (const controller of reading) controller.abort();
  for (const entry of [...queue]) entry.controller.abort();
  for (const controller of active) controller.abort();
  server.close(() => process.exit(0));
});
