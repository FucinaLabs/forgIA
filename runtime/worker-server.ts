import http from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
async function cleanupTempPrefixes() {
  const root = tmpdir();
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  await Promise.all(
    entries
      .filter(
        (entry) =>
          entry.isDirectory() &&
          (entry.name.startsWith("forgia-turn-") ||
            entry.name.startsWith("forgia-session-")),
      )
      .map((entry) =>
        rm(join(root, entry.name), { recursive: true, force: true }).catch(
          () => undefined,
        ),
      ),
  );
}
await cleanupTempPrefixes();

function parseJsonLine(rawLine: string): Record<string, unknown> | null {
  if (!rawLine.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(rawLine);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

let busy = false;
let stage: "starting" | "thinking" = "starting";
let turnStartedAt: number | null = null;
let turnsCompleted = 0;
let turnsFailed = 0;
let child: ChildProcess | undefined;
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
  if (!isAuthorized(request.headers.authorization))
    return send(401, { error: "unauthorized" });
  if (request.method === "GET" && request.url === "/health") {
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
  if (!request.headers["content-type"]?.startsWith("application/json"))
    return send(415, { error: "json-required" });
  busy = true;
  stage = "starting";
  turnStartedAt = Date.now();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let turnTmpDir: string | undefined;
  const killChildGroup = (target: typeof child) => {
    if (!target?.pid) return;
    try {
      process.kill(-target.pid, "SIGKILL");
    } catch {
      target.kill("SIGKILL");
    }
  };
  const cancel = () => {
    stopped = true;
    killChildGroup(child);
  };
  request.on("aborted", cancel);
  response.on("close", () => {
    if (!response.writableEnded) cancel();
  });
  try {
    timer = setTimeout(cancel, timeout);
    const parsed = interviewInput.safeParse(await readJson(request));
    if (
      !parsed.success ||
      (parsed.data.provider === "fixture" &&
        process.env.FORGIA_PI_FIXTURE !== "1")
    )
      return send(400, { error: "input-invalid" });
    if (stopped) throw new Error("aborted");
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
          ...(process.env.FORGIA_SESSIONS_DIR
            ? { FORGIA_SESSIONS_DIR: process.env.FORGIA_SESSIONS_DIR }
            : {}),
          ...(process.env.FORGIA_SESSION_ENCRYPTION_KEY ||
          process.env.BETTER_AUTH_SECRET
            ? {
                FORGIA_SESSION_ENCRYPTION_KEY:
                  process.env.FORGIA_SESSION_ENCRYPTION_KEY ||
                  process.env.BETTER_AUTH_SECRET,
              }
            : {}),
          ...(process.env.FORGIA_SESSION_KEY_ID
            ? { FORGIA_SESSION_KEY_ID: process.env.FORGIA_SESSION_KEY_ID }
            : {}),
          ...(process.env.FORGIA_SESSION_PREVIOUS_KEYS
            ? {
                FORGIA_SESSION_PREVIOUS_KEYS:
                  process.env.FORGIA_SESSION_PREVIOUS_KEYS,
              }
            : {}),
          ...(process.env.FORGIA_SKILLS_DIR
            ? { FORGIA_SKILLS_DIR: process.env.FORGIA_SKILLS_DIR }
            : {}),
          ...(process.env.FORGIA_PI_FIXTURE === "1"
            ? { FORGIA_PI_FIXTURE: "1" }
            : {}),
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
    let nonStreamSize = 0;
    let exceeded = false;
    let lineBuffer = "";
    processChild.stdout.on("data", (chunk: Buffer) => {
      lineBuffer += chunk.toString("utf8");
      const parts = lineBuffer.split("\n");
      lineBuffer = parts.pop() || "";
      for (const rawLine of parts) {
        const parsedLine = parseJsonLine(rawLine);
        if (!parsedLine) continue;
        if ("stream" in parsedLine) {
          const streamObj = (parsedLine as { stream?: { stage?: string } })
            .stream;
          if (streamObj?.stage === "thinking") stage = "thinking";
          if (!response.destroyed && response.writable)
            response.write(rawLine + "\n");
          continue;
        }
        nonStreamSize += Buffer.byteLength(rawLine, "utf8");
        if (nonStreamSize > 512 * 1024) {
          exceeded = true;
          killChildGroup(processChild);
          return;
        }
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
      }
    });
    processChild.stdin.on("error", () => {});
    const exit = new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
    }>((resolve, reject) => {
      processChild.once("error", reject);
      processChild.once("close", (code, signal) => resolve({ code, signal }));
    });
    processChild.stdin.end(JSON.stringify(parsed.data) + "\n");
    const { code, signal } = await exit;
    if (lineBuffer.trim()) {
      try {
        const tail: unknown = JSON.parse(lineBuffer);
        if (tail && typeof tail === "object" && !("stream" in tail)) {
          if ("trace" in tail && trace.length < 128)
            trace.push((tail as { trace: unknown }).trace);
          else if (!("trace" in tail))
            finalPayload = tail as Record<string, unknown>;
        }
      } catch {
        /* malformed trailing line */
      }
    }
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
    if (stopped || code !== 0 || exceeded) {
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
        ...(failure.success && !stopped
          ? {
              ...failure.data,
              ...(failure.data.error === "reply-missing" && missingRepository
                ? { error: "reply-repository-required" }
                : {}),
            }
          : { error: stopped ? "runtime-timeout" : "runtime-failed" }),
        diagnostics: {
          ...(failure.success ? failure.data.diagnostics : {}),
          ...diagnostics,
        },
      });
      const responseFailure = combined.success ? combined.data : undefined;
      turnsFailed += 1;
      return endNdjson({
        status:
          stopped || responseFailure?.error === "runtime-timeout" ? 504 : 502,
        failure: responseFailure ?? {
          error: stopped ? "runtime-timeout" : "runtime-failed",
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
      send(stopped ? 504 : 502, {
        error: stopped ? "runtime-timeout" : "runtime-failed",
      });
    } else if (!response.destroyed) {
      response.end(
        JSON.stringify({
          status: stopped ? 504 : 502,
          failure: { error: stopped ? "runtime-timeout" : "runtime-failed" },
        }) + "\n",
      );
    }
  } finally {
    if (timer) clearTimeout(timer);
    if (turnTmpDir)
      await rm(turnTmpDir, { recursive: true, force: true }).catch(
        () => undefined,
      );
    await cleanupTempPrefixes();
    child = undefined;
    stage = "starting";
    turnStartedAt = null;
    busy = false;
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
server.listen(Number(process.env.FORGIA_WORKER_PORT || 4320), "0.0.0.0");
process.on("SIGTERM", () => {
  child?.kill("SIGKILL");
  server.close(() => process.exit(0));
});
