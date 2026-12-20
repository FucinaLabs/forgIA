import http from "node:http";
import {
  grantStep,
  assertStepStopped,
  removeStepTemp,
} from "./impl-sandbox.ts";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync } from "node:fs";
import { chmod, lstat, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBearerAuthorizer, readJson } from "./contract.ts";
import {
  checkRuntimeRoute,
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

const tempRoot = tmpdir();
const tempInfo = await lstat(tempRoot);
if (
  !tempInfo.isDirectory() ||
  tempInfo.uid !== process.getuid?.() ||
  (tempInfo.mode & 0o777) !== 0o711
)
  throw Error("impl-worker-temp-invalid");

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

// The Compose worker handles one step at a time in a private PID namespace.
// On an unverifiable exit, retire it before a success response or reuse.
// Exiting the supervised service lets container init end the whole namespace.
function retireWorker(gate?: string): never {
  // A cancelled attempt may already have been removed by the web service.
  if (gate) {
    try {
      chmodSync(gate, 0o700);
    } catch {
      /* Do not delay namespace teardown. */
    }
  }
  console.error("Implementation worker retired after incomplete step cleanup");
  process.exit(1);
}

function checkOnExit(
  agent: ChildProcess,
  sandboxId: number,
  retire: () => never,
) {
  return new Promise<void>((resolve) => {
    agent.once("error", () => {
      if (!agent.pid) resolve();
    });
    // Waiting for 'close' first could hang on an inherited pipe.
    agent.once("exit", (code) => {
      // Only a completed wait for all descendants permits worker reuse.
      // Signals (including cancellation) bypass the launcher's final wait.
      if (code !== 0 && code !== 1) retire();
      void assertStepStopped(sandboxId).then(resolve, retire);
    });
  });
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
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let turnTmpDir: string | undefined;
  let stepArgs: string[] | undefined;
  let gate: string | undefined;
  let activeAgent: ChildProcess | undefined;
  const retire = () => retireWorker(gate);
  const guard = createWorkerRequestGuard({
    request,
    response,
    getChild: () => activeAgent,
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
    watchdog = setTimeout(retire, effectiveTimeout + 5000);
    currentRole = parsed.data.role;
    turnTmpDir = await mkdtemp(join(tempRoot, "forgia-impl-turn-"));
    const sandbox = await grantStep(parsed.data, turnTmpDir);
    stepArgs = sandbox.args;
    gate = sandbox.gate;
    if (guard.isStopped()) throw Error("aborted");
    const workerScript = new URL("impl-worker.ts", import.meta.url).pathname;
    const processChild = spawn(
      sandbox.agentLauncher,
      [...sandbox.args, process.execPath, workerScript],
      {
        stdio: ["pipe", "pipe", "ignore"],
        detached: true,
        env: buildChildEnv(turnTmpDir, effectiveTimeout),
      },
    );
    child = activeAgent = processChild;
    const stopped = checkOnExit(processChild, parsed.data.sandboxId, retire);
    response.writeHead(200, {
      "content-type": "application/x-ndjson",
      "cache-control": "no-store",
    });
    const outcome = await collectChildOutput(
      processChild,
      parsed.data,
      response,
    ).finally(() => stopped);
    await chmod(gate, 0o700);
    gate = undefined;
    await removeStepTemp(turnTmpDir, stepArgs).catch(retire);
    turnTmpDir = undefined;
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
    clearTimeout(timer);
    if (gate)
      await chmod(gate, 0o700).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") retire();
      });
    if (turnTmpDir) await removeStepTemp(turnTmpDir, stepArgs).catch(retire);
    clearTimeout(watchdog);
    child = activeAgent = undefined;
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
