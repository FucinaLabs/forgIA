import http from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildSharedSessionEnv,
  checkRuntimeRoute,
  cleanupTempPrefixes,
  cleanupWorkerTurnTemp,
  createWorkerRequestGuard,
  isAllowedRuntimePayload,
  isHealthRequest,
  isJsonPost,
  runNdjsonWorkerChild,
  startRuntimeHttpServer,
  type JsonSender,
} from "./http-helpers.ts";
import {
  createBearerAuthorizer,
  interviewInput,
  interviewOutput,
  readJson,
} from "./contract.ts";
import { runtimeFailureSchema } from "../shared/schemas/ai-errors.ts";

const isAuthorized = await createBearerAuthorizer();
const timeout = Number(process.env.FORGIA_PI_TIMEOUT_MS || 180000);
const rawMaxToolCalls = process.env.FORGIA_AI_MAX_TOOL_CALLS?.trim();
const maxToolCalls = Number(rawMaxToolCalls ? rawMaxToolCalls : 100);
if (
  !Number.isInteger(timeout) ||
  timeout < 1000 ||
  timeout > 600000 ||
  !Number.isInteger(maxToolCalls) ||
  maxToolCalls < 0 ||
  maxToolCalls > 500
)
  throw new Error("runtime-config-invalid");
const TEMP_PREFIXES = ["forgia-turn-", "forgia-session-"];
await cleanupTempPrefixes(TEMP_PREFIXES);

let busy = false;
let stage: "starting" | "thinking" = "starting";
let turnStartedAt: number | null = null;
let turnsCompleted = 0;
let turnsFailed = 0;
let child: ChildProcess | undefined;
async function handleRequest(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  send: JsonSender,
) {
  if (!checkRuntimeRoute(request, isAuthorized, send)) return;
  if (isHealthRequest(request)) {
    const memory = process.memoryUsage();
    return send(200, {
      status: "ok",
      busy,
      ...(busy
        ? {
            stage,
            turnDurationMs: turnStartedAt ? Date.now() - turnStartedAt : 0,
          }
        : {}),
      uptimeSeconds: Math.floor(process.uptime()),
      turnsCompleted,
      turnsFailed,
      maxToolCalls,
      memory: {
        rssBytes: memory.rss,
        heapUsedBytes: memory.heapUsed,
      },
    });
  }
  if (request.method !== "POST" || request.url !== "/turn")
    return send(404, { error: "not-found" });
  if (busy) return send(429, { error: "runtime-busy" });
  if (!isJsonPost(request, send)) return;
  busy = true;
  stage = "starting";
  turnStartedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let turnTmpDir: string | undefined;
  const guard = createWorkerRequestGuard({
    request,
    response,
    getChild: () => child,
  });
  try {
    timer = setTimeout(guard.cancel, timeout);
    const parsed = interviewInput.safeParse(await readJson(request));
    if (!isAllowedRuntimePayload(parsed) || !parsed.success)
      return send(400, { error: "input-invalid" });
    if (guard.isStopped()) throw new Error("aborted");
    turnTmpDir = await mkdtemp(join(tmpdir(), "forgia-turn-"));
    // Fresh process for every turn; never inherit server authentication secrets.
    const processChild = spawn(
      process.execPath,
      [new URL("worker.ts", import.meta.url).pathname],
      {
        stdio: ["pipe", "pipe", "ignore"],
        detached: true,
        env: {
          PATH: process.env.PATH,
          NODE_ENV: "production",
          HOME: "/tmp",
          TMPDIR: turnTmpDir,
          PI_CODING_AGENT_DIR: "/tmp/pi",
          PI_OFFLINE: process.env.PI_OFFLINE || "1",
          FORGIA_PI_TIMEOUT_MS: String(timeout),
          FORGIA_AI_MAX_TOOL_CALLS: String(maxToolCalls),
          ...(process.env.FORGIA_REPOS_DIR
            ? { FORGIA_REPOS_DIR: process.env.FORGIA_REPOS_DIR }
            : {}),
          ...buildSharedSessionEnv(),
        },
      },
    );
    child = processChild;
    response.writeHead(200, {
      "content-type": "application/x-ndjson",
      "cache-control": "no-store",
    });
    const trace: unknown[] = [];
    let finalPayload: Record<string, unknown> | undefined;
    const { code, signal, exceeded } = await runNdjsonWorkerChild({
      processChild,
      payload: parsed.data,
      response,
      onThinking: () => {
        stage = "thinking";
      },
      onNonStreamLine: (parsedLine, rawLine) => {
        if ("trace" in parsedLine) {
          if (trace.length < 128) trace.push(parsedLine.trace);
          if (
            rawLine.includes('"turn-start"') ||
            rawLine.includes('"tool-start"')
          )
            stage = "thinking";
        } else {
          finalPayload = parsedLine;
        }
      },
    });
    const diagnostics = {
      trace,
      exitCode: code,
      ...(signal
        ? {
            signal: ["SIGKILL", "SIGTERM", "SIGABRT", "SIGSEGV"].includes(
              signal,
            )
              ? signal
              : "other",
          }
        : {}),
      ...(exceeded ? { outputExceeded: true } : {}),
    };
    const endNdjson = (payload: unknown) => {
      if (!response.destroyed) response.end(JSON.stringify(payload) + "\n");
    };
    if (guard.isStopped() || code !== 0 || exceeded) {
      const workerErr =
        !exceeded && finalPayload && "failure" in finalPayload
          ? finalPayload.failure
          : undefined;
      const failure = runtimeFailureSchema.safeParse(workerErr);
      const missingRepository = trace.some(
        (item) =>
          item &&
          typeof item === "object" &&
          "reason" in item &&
          item.reason === "reply-not-ready",
      );
      const combined = runtimeFailureSchema.safeParse({
        ...(failure.success && !guard.isStopped()
          ? {
              ...failure.data,
              ...(failure.data.error === "reply-missing" && missingRepository
                ? { error: "reply-repository-required" }
                : {}),
            }
          : {
              error: guard.isStopped() ? "runtime-timeout" : "runtime-failed",
            }),
        diagnostics: {
          ...(failure.success ? failure.data.diagnostics : {}),
          ...diagnostics,
        },
      });
      const responseFailure = combined.success ? combined.data : undefined;
      turnsFailed += 1;
      return endNdjson({
        status:
          guard.isStopped() || responseFailure?.error === "runtime-timeout"
            ? 504
            : 502,
        failure: responseFailure ?? {
          error: guard.isStopped() ? "runtime-timeout" : "runtime-failed",
        },
      });
    }
    const result = interviewOutput.parse(
      finalPayload && "result" in finalPayload ? finalPayload.result : {},
    );
    turnsCompleted += 1;
    endNdjson({ result });
  } catch {
    turnsFailed += 1;
    if (!response.headersSent) {
      send(guard.isStopped() ? 504 : 502, {
        error: guard.isStopped() ? "runtime-timeout" : "runtime-failed",
      });
    } else if (!response.destroyed) {
      response.end(
        JSON.stringify({
          status: guard.isStopped() ? 504 : 502,
          failure: {
            error: guard.isStopped() ? "runtime-timeout" : "runtime-failed",
          },
        }) + "\n",
      );
    }
  } finally {
    await cleanupWorkerTurnTemp({
      timer,
      turnTmpDir,
      prefixes: TEMP_PREFIXES,
    });
    child = undefined;
    stage = "starting";
    turnStartedAt = null;
    busy = false;
  }
}
startRuntimeHttpServer({
  port: Number(process.env.FORGIA_WORKER_PORT || 4320),
  requestTimeoutMs: timeout,
  handleRequest,
  onShutdown: () => child?.kill("SIGKILL"),
});
