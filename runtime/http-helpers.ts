import http from "node:http";
import type { ChildProcess } from "node:child_process";
import { readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type JsonSender = (status: number, body: unknown) => void;

export function createJsonSender(response: http.ServerResponse): JsonSender {
  return (status: number, body: unknown) => {
    if (response.destroyed) return;
    response.writeHead(status, {
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    response.end(JSON.stringify(body));
  };
}

export function startRuntimeHttpServer(params: {
  port: number;
  requestTimeoutMs: number;
  handleRequest: (
    request: http.IncomingMessage,
    response: http.ServerResponse,
    send: JsonSender,
  ) => Promise<void>;
  onShutdown?: () => void;
}) {
  const server = http.createServer((request, response) => {
    const send = createJsonSender(response);
    params.handleRequest(request, response, send).catch(() => {
      if (!response.headersSent && !response.destroyed) {
        send(500, { error: "runtime-failed" });
      }
    });
  });
  server.requestTimeout = params.requestTimeoutMs;
  server.headersTimeout = 10_000;
  server.listen(params.port, "0.0.0.0");
  process.on("SIGTERM", () => {
    params.onShutdown?.();
    server.close(() => process.exit(0));
  });
  return server;
}

export async function cleanupTempPrefixes(prefixes: string[]): Promise<void> {
  const root = tmpdir();
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  await Promise.all(
    entries
      .filter(
        (entry) =>
          entry.isDirectory() &&
          prefixes.some((prefix) => entry.name.startsWith(prefix)),
      )
      .map((entry) =>
        rm(join(root, entry.name), { recursive: true, force: true }).catch(
          () => undefined,
        ),
      ),
  );
}

export function parseJsonLine(rawLine: string): Record<string, unknown> | null {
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

export function killChildGroup(target: ChildProcess | undefined): void {
  if (!target?.pid) return;
  try {
    process.kill(-target.pid, "SIGKILL");
  } catch {
    target.kill("SIGKILL");
  }
}

export function attachAbortOnClose(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  onAbort: () => void,
): void {
  request.on("aborted", onAbort);
  response.on("close", () => {
    if (!response.writableEnded) onAbort();
  });
}

export function isAuthorizedRuntimeRequest(
  request: http.IncomingMessage,
  isAuthorized: (header: string | undefined) => boolean,
  send: JsonSender,
): boolean {
  if (!isAuthorized(request.headers.authorization)) {
    send(401, { error: "unauthorized" });
    return false;
  }
  return true;
}

export function isJsonPost(
  request: http.IncomingMessage,
  send: JsonSender,
): boolean {
  if (!request.headers["content-type"]?.startsWith("application/json")) {
    send(415, { error: "json-required" });
    return false;
  }
  return true;
}

export function isAllowedRuntimePayload(parsed: {
  success: boolean;
  data?: { provider: string };
}): boolean {
  return (
    parsed.success &&
    !!parsed.data &&
    (parsed.data.provider !== "fixture" ||
      process.env.FORGIA_PI_FIXTURE === "1")
  );
}

export function isHealthRequest(request: http.IncomingMessage): boolean {
  return request.method === "GET" && request.url === "/health";
}

export function checkRuntimeRoute(
  request: http.IncomingMessage,
  isAuthorized: (header: string | undefined) => boolean,
  send: JsonSender,
): boolean {
  return isAuthorizedRuntimeRequest(request, isAuthorized, send);
}

export function createNdjsonStdoutHandler(params: {
  response: http.ServerResponse;
  maxNonStreamBytes: number;
  onThinking: () => void;
  onLimitExceeded: () => void;
  onNonStreamLine: (parsed: Record<string, unknown>, rawLine: string) => void;
}) {
  let nonStreamSize = 0;
  let lineBuffer = "";
  const pushChunk = (chunk: Buffer) => {
    lineBuffer += chunk.toString("utf8");
    const parts = lineBuffer.split("\n");
    lineBuffer = parts.pop() || "";
    for (const rawLine of parts) {
      const parsed = parseJsonLine(rawLine);
      if (!parsed) continue;
      if ("stream" in parsed) {
        const streamObj = (parsed as { stream?: { stage?: string } }).stream;
        if (streamObj?.stage === "thinking") params.onThinking();
        if (!params.response.destroyed && params.response.writable) {
          params.response.write(rawLine + "\n");
        }
        continue;
      }
      nonStreamSize += Buffer.byteLength(rawLine, "utf8");
      if (nonStreamSize > params.maxNonStreamBytes) {
        params.onLimitExceeded();
        return;
      }
      params.onNonStreamLine(parsed, rawLine);
    }
  };
  const flush = () => {
    if (!lineBuffer.trim()) return;
    const tail = parseJsonLine(lineBuffer);
    if (tail && !("stream" in tail)) params.onNonStreamLine(tail, lineBuffer);
  };
  return { pushChunk, flush };
}

export function createWorkerRequestGuard(params: {
  request: http.IncomingMessage;
  response: http.ServerResponse;
  getChild: () => ChildProcess | undefined;
}) {
  let stopped = false;
  const cancel = () => {
    stopped = true;
    killChildGroup(params.getChild());
  };
  attachAbortOnClose(params.request, params.response, cancel);
  return {
    cancel,
    isStopped: () => stopped,
  };
}

export async function runNdjsonWorkerChild(params: {
  processChild: ChildProcess;
  payload: unknown;
  response: http.ServerResponse;
  onThinking: () => void;
  onNonStreamLine: (parsed: Record<string, unknown>, rawLine: string) => void;
}): Promise<{
  code: number | null;
  signal: NodeJS.Signals | null;
  exceeded: boolean;
}> {
  let exceeded = false;
  const streamHandler = createNdjsonStdoutHandler({
    response: params.response,
    maxNonStreamBytes: 512 * 1024,
    onThinking: params.onThinking,
    onLimitExceeded: () => {
      exceeded = true;
      killChildGroup(params.processChild);
    },
    onNonStreamLine: params.onNonStreamLine,
  });
  params.processChild.stdout!.on("data", streamHandler.pushChunk);
  params.processChild.stdin!.on("error", () => {});
  const exit = new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>((resolve, reject) => {
    params.processChild.once("error", reject);
    params.processChild.once("close", (code, signal) =>
      resolve({ code, signal }),
    );
  });
  params.processChild.stdin!.end(JSON.stringify(params.payload) + "\n");
  const { code, signal } = await exit;
  streamHandler.flush();
  return { code, signal, exceeded };
}

export async function cleanupWorkerTurnTemp(params: {
  timer: ReturnType<typeof setTimeout> | undefined;
  turnTmpDir: string | undefined;
  prefixes: string[];
}): Promise<void> {
  if (params.timer) clearTimeout(params.timer);
  if (params.turnTmpDir) {
    await rm(params.turnTmpDir, { recursive: true, force: true }).catch(
      () => undefined,
    );
  }
  await cleanupTempPrefixes(params.prefixes);
}

export function buildSharedSessionEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  if (process.env.FORGIA_SESSIONS_DIR) {
    env.FORGIA_SESSIONS_DIR = process.env.FORGIA_SESSIONS_DIR;
  }
  const encKey =
    process.env.FORGIA_SESSION_ENCRYPTION_KEY || process.env.BETTER_AUTH_SECRET;
  if (encKey) env.FORGIA_SESSION_ENCRYPTION_KEY = encKey;
  if (process.env.FORGIA_SESSION_KEY_ID) {
    env.FORGIA_SESSION_KEY_ID = process.env.FORGIA_SESSION_KEY_ID;
  }
  if (process.env.FORGIA_SESSION_PREVIOUS_KEYS) {
    env.FORGIA_SESSION_PREVIOUS_KEYS = process.env.FORGIA_SESSION_PREVIOUS_KEYS;
  }
  if (process.env.FORGIA_SKILLS_DIR) {
    env.FORGIA_SKILLS_DIR = process.env.FORGIA_SKILLS_DIR;
  }
  if (process.env.FORGIA_PI_FIXTURE === "1") {
    env.FORGIA_PI_FIXTURE = "1";
  }
  return env;
}
