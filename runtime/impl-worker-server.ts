import http from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import { chmod, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBearerAuthorizer, readJson } from "./contract.ts";
import {
  checkRuntimeRoute,
  cleanupTempPrefixes,
  cleanupWorkerTurnTemp,
  createWorkerRequestGuard,
  isAllowedRuntimePayload,
  isHealthRequest,
  isJsonPost,
  killChildGroup,
  runNdjsonWorkerChild,
  startRuntimeHttpServer,
  type JsonSender,
} from "./http-helpers.ts";
import {
  IMPL_MAX_INPUT,
  implStepInputSchema,
  implStepOutputSchema,
  type ImplStepInput,
} from "./impl-contract.ts";
import { runtimeFailureSchema } from "../shared/schemas/ai-errors.ts";

const isAuthorized = await createBearerAuthorizer();
const stepTimeout = Number(process.env.FORGIA_IMPL_STEP_TIMEOUT_MS || 900_000);
const rawMaxToolCalls = process.env.FORGIA_IMPL_MAX_TOOL_CALLS?.trim();
const maxToolCalls = Number(rawMaxToolCalls ? rawMaxToolCalls : 150);
if (
  !Number.isInteger(stepTimeout) ||
  stepTimeout < 5000 ||
  stepTimeout > 7_200_000 ||
  !Number.isInteger(maxToolCalls) ||
  maxToolCalls < 0 ||
  maxToolCalls > 1000
)
  throw new Error("impl-worker-config-invalid");

const TEMP_PREFIXES = ["forgia-impl-turn-"];
await cleanupTempPrefixes(TEMP_PREFIXES);

function buildChildEnv(turnTmpDir: string, effectiveTimeout: number) {
  return {
    PATH: process.env.PATH,
    NODE_ENV: "production",
    HOME: turnTmpDir,
    TMPDIR: turnTmpDir,
    PI_CODING_AGENT_DIR: join(turnTmpDir, "pi"),
    PI_OFFLINE: process.env.PI_OFFLINE || "1",
    FORGIA_IMPL_STEP_TIMEOUT_MS: String(effectiveTimeout),
    FORGIA_IMPL_MAX_TOOL_CALLS: String(maxToolCalls),
    ...(process.env.FORGIA_IMPL_WORKSPACES_DIR
      ? { FORGIA_IMPL_WORKSPACES_DIR: process.env.FORGIA_IMPL_WORKSPACES_DIR }
      : {}),
    ...(process.env.FORGIA_PI_FIXTURE === "1"
      ? { FORGIA_PI_FIXTURE: "1" }
      : {}),
  };
}

let busy = false;
let stage: "starting" | "thinking" = "starting";
let currentRole: string | null = null;
let stepStartedAt: number | null = null;
let stepsCompleted = 0;
let stepsFailed = 0;
let child: ChildProcess | undefined;

async function collectChildOutput(
  processChild: ChildProcess,
  payload: ImplStepInput,
  response: http.ServerResponse,
) {
  let finalPayload: Record<string, unknown> | undefined;
  const { code, exceeded } = await runNdjsonWorkerChild({
    processChild,
    payload,
    response,
    onThinking: () => {
      stage = "thinking";
    },
    onNonStreamLine: (parsed) => {
      finalPayload = parsed;
    },
  });
  return { code, exceeded, finalPayload };
}

function writeStepNdjsonResult(
  response: http.ServerResponse,
  outcome: {
    code: number | null;
    exceeded: boolean;
    finalPayload?: Record<string, unknown>;
  },
  stopped: boolean,
) {
  const endNdjson = (payload: unknown) => {
    if (!response.destroyed) response.end(JSON.stringify(payload) + "\n");
  };
  if (stopped || outcome.code !== 0 || outcome.exceeded) {
    const workerErr =
      !outcome.exceeded &&
      outcome.finalPayload &&
      "failure" in outcome.finalPayload
        ? outcome.finalPayload.failure
        : undefined;
    const failure = runtimeFailureSchema.safeParse(workerErr);
    stepsFailed += 1;
    endNdjson({
      status: stopped ? 504 : 502,
      failure:
        failure.success && !stopped
          ? failure.data
          : { error: stopped ? "runtime-timeout" : "runtime-failed" },
    });
    return;
  }
  const result = implStepOutputSchema.parse(
    outcome.finalPayload && "result" in outcome.finalPayload
      ? outcome.finalPayload.result
      : {},
  );
  stepsCompleted += 1;
  endNdjson({ result });
}

async function handleStepRequest(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  send: JsonSender,
) {
  if (busy) return send(429, { error: "runtime-busy" });
  if (!isJsonPost(request, send)) return;

  busy = true;
  stage = "starting";
  stepStartedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let turnTmpDir: string | undefined;
  const guard = createWorkerRequestGuard({
    request,
    response,
    getChild: () => child,
  });

  try {
    const parsed = implStepInputSchema.safeParse(
      await readJson(request, IMPL_MAX_INPUT),
    );
    if (!isAllowedRuntimePayload(parsed) || !parsed.success)
      return send(400, { error: "input-invalid" });
    if (guard.isStopped()) throw new Error("aborted");

    const effectiveTimeout = Math.min(
      parsed.data.timeoutMs ?? stepTimeout,
      stepTimeout,
    );
    timer = setTimeout(guard.cancel, effectiveTimeout);
    currentRole = parsed.data.role;
    turnTmpDir = await mkdtemp(join(tmpdir(), "forgia-impl-turn-"));
    // Drop the worker child (and any coder bash commands) to an unprivileged sandbox UID with zero
    // effective/permitted/inheritable/ambient capabilities so it cannot read
    // /run/secrets/pi-runtime-token (1000:1000 0600), read /proc/<server-pid>/environ, or escalate back.
    const workerScript = new URL("impl-worker.ts", import.meta.url).pathname;
    const sandboxUid = process.env.FORGIA_IMPL_SANDBOX_UID?.trim();
    const useSandbox =
      Boolean(sandboxUid) &&
      /^\d+$/.test(sandboxUid!) &&
      Number(sandboxUid) > 1000;
    if (useSandbox) await chmod(turnTmpDir, 0o770);
    const spawnCmd = useSandbox ? "setpriv" : process.execPath;
    const spawnArgs = useSandbox
      ? [
          `--reuid=${sandboxUid}`,
          "--regid=1000",
          "--clear-groups",
          "--inh-caps=-all",
          "--ambient-caps=-all",
          "--bounding-set=-all",
          "--",
          process.execPath,
          workerScript,
        ]
      : [workerScript];
    const processChild = spawn(spawnCmd, spawnArgs, {
      stdio: ["pipe", "pipe", "ignore"],
      detached: true,
      env: buildChildEnv(turnTmpDir, effectiveTimeout),
    });
    child = processChild;
    response.writeHead(200, {
      "content-type": "application/x-ndjson",
      "cache-control": "no-store",
    });
    const outcome = await collectChildOutput(
      processChild,
      parsed.data,
      response,
    );
    writeStepNdjsonResult(response, outcome, guard.isStopped());
  } catch {
    stepsFailed += 1;
    const status = guard.isStopped() ? 504 : 502;
    const errorCode = guard.isStopped() ? "runtime-timeout" : "runtime-failed";
    if (!response.headersSent) send(status, { error: errorCode });
    else if (!response.destroyed)
      response.end(
        JSON.stringify({ status, failure: { error: errorCode } }) + "\n",
      );
  } finally {
    await cleanupWorkerTurnTemp({
      timer,
      turnTmpDir,
      prefixes: TEMP_PREFIXES,
    });
    child = undefined;
    currentRole = null;
    stage = "starting";
    stepStartedAt = null;
    busy = false;
  }
}

async function handleRequest(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  send: JsonSender,
) {
  if (!checkRuntimeRoute(request, isAuthorized, send)) return;
  if (isHealthRequest(request)) {
    return send(200, {
      status: "ok",
      busy,
      ...(busy
        ? {
            stage,
            ...(currentRole ? { role: currentRole } : {}),
            stepDurationMs: stepStartedAt ? Date.now() - stepStartedAt : 0,
          }
        : {}),
      stepsCompleted,
      stepsFailed,
    });
  }
  if (request.method !== "POST" || request.url !== "/step")
    return send(404, { error: "not-found" });
  await handleStepRequest(request, response, send);
}

startRuntimeHttpServer({
  port: Number(process.env.FORGIA_IMPL_WORKER_PORT || 4322),
  requestTimeoutMs: stepTimeout,
  handleRequest,
  onShutdown: () => killChildGroup(child),
});
