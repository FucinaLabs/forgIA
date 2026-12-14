import http from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createHash, timingSafeEqual } from "node:crypto";
import { interviewInput, interviewOutput, readJson } from "./contract.ts";
import { runtimeFailureSchema } from "../shared/schemas/ai-errors.ts";

const token = (
  await readFile(
    process.env.FORGIA_PI_TOKEN_FILE || "/run/secrets/pi-runtime-token",
    "utf8",
  )
).trim();
if (token.length < 32) throw new Error("runtime-token-required");
const digest = (value: string) => createHash("sha256").update(value).digest();
const expected = digest(`Bearer ${token}`);
const timeout = Number(process.env.FORGIA_PI_TIMEOUT_MS || 110000);
if (!Number.isInteger(timeout) || timeout < 1000 || timeout > 120000)
  throw new Error("runtime-config-invalid");
let busy = false;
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
  if (!timingSafeEqual(expected, digest(request.headers.authorization || "")))
    return send(401, { error: "unauthorized" });
  if (request.method === "GET" && request.url === "/health")
    return send(200, { status: "ok", busy });
  if (request.method !== "POST" || request.url !== "/turn")
    return send(404, { error: "not-found" });
  if (busy) return send(429, { error: "runtime-busy" });
  if (!request.headers["content-type"]?.startsWith("application/json"))
    return send(415, { error: "json-required" });
  busy = true;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    stopped = true;
    child?.kill("SIGKILL");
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
    // Fresh process for every turn; never inherit server authentication secrets.
    const processChild = spawn(
      process.execPath,
      [new URL("worker.ts", import.meta.url).pathname],
      {
        stdio: ["pipe", "pipe", "ignore"],
        env: {
          PATH: process.env.PATH,
          NODE_ENV: "production",
          HOME: "/tmp",
          PI_CODING_AGENT_DIR: "/tmp/pi",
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
    const chunks: Buffer[] = [];
    let size = 0;
    let exceeded = false;
    processChild.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 256 * 1024) {
        exceeded = true;
        processChild.kill("SIGKILL");
      } else chunks.push(chunk);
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
    const lines = Buffer.concat(chunks).toString("utf8").trim().split("\n");
    const trace: unknown[] = [];
    for (const line of lines) {
      try {
        const entry: unknown = JSON.parse(line);
        if (entry && typeof entry === "object" && "trace" in entry)
          trace.push(entry.trace);
      } catch {
        /* malformed worker output is not logged */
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
    if (stopped || code !== 0 || exceeded) {
      let workerErr: unknown;
      if (!exceeded) {
        try {
          const lastLine = lines.at(-1);
          if (lastLine) workerErr = JSON.parse(lastLine);
        } catch {
          // ignore non-JSON stdout
        }
      }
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
      return send(
        stopped ? 504 : 502,
        combined.success
          ? combined.data
          : { error: stopped ? "runtime-timeout" : "runtime-failed" },
      );
    }
    send(200, interviewOutput.parse(JSON.parse(lines.at(-1) || "")));
  } catch {
    send(stopped ? 504 : 502, {
      error: stopped ? "runtime-timeout" : "runtime-failed",
    });
  } finally {
    if (timer) clearTimeout(timer);
    child = undefined;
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
