import { createAuthService } from "./auth.ts";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { createHash, timingSafeEqual } from "node:crypto";
import { interviewInput, readJson, type InterviewInput } from "./contract.ts";
import { runtimeFailureCodeSchema } from "../shared/schemas/ai-errors.ts";
import { RuntimeTurnError, sanitizeDiagnostic } from "./errors.ts";
import { runInterview, cleanAbandoned, releaseSession } from "./pool.ts";

const token = (
  await readFile(
    process.env.FORGIA_PI_TOKEN_FILE || "/run/secrets/pi-runtime-token",
    "utf8",
  )
).trim();
if (token.length < 32) throw new Error("runtime-token-required");
const digest = (value: string) => createHash("sha256").update(value).digest();
const expected = digest(`Bearer ${token}`);
const active = new Set<AbortController>();
const stages = new Map<string, string>();
const authService = createAuthService();
const concurrency = Number(
  process.env.FORGIA_AI_WORKERS || process.env.FORGIA_PI_CONCURRENCY || 2,
);
const timeout = Number(process.env.FORGIA_PI_TIMEOUT_MS || 110000);
if (
  !Number.isInteger(concurrency) ||
  concurrency < 1 ||
  concurrency > 100 ||
  !Number.isInteger(timeout) ||
  timeout < 1000 ||
  timeout > 120000
)
  throw new Error("runtime-config-invalid");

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
  if (!timingSafeEqual(expected, digest(request.headers.authorization || ""))) {
    send(401, { error: "unauthorized" });
    return;
  }
  if (request.method === "GET" && request.url === "/health") {
    send(200, { status: "ok" });
    return;
  }
  const job = request.url?.match(/^\/progress\/([a-f0-9-]{36})$/);
  if (request.method === "GET" && job) {
    send(200, { stage: stages.get(job[1]!) || "preparing" });
    return;
  }
  const release = request.url?.match(/^\/release\/([a-f0-9-]{36})$/);
  if (request.method === "POST" && release) {
    await releaseSession(release[1]!).catch(() => {});
    send(200, { ok: true });
    return;
  }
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
  if (active.size >= concurrency) {
    send(429, { error: "runtime-busy" });
    return;
  }
  const controller = new AbortController();
  active.add(controller);
  const timer = setTimeout(() => controller.abort(), timeout);
  request.on("aborted", () => controller.abort());
  response.on("close", () => {
    if (!response.writableEnded) controller.abort();
  });
  let turn: InterviewInput | undefined;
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
    const started = Date.now();
    try {
      send(
        200,
        await runInterview(parsed.data, controller.signal, (stage) => {
          if (parsed.data.jobId) stages.set(parsed.data.jobId, stage);
        }),
      );
    } finally {
      console.info(
        JSON.stringify({
          event: "interview-turn",
          jobId: parsed.data.jobId,
          durationMs: Date.now() - started,
          aborted: controller.signal.aborted,
        }),
      );
      if (parsed.data.jobId) {
        const key = parsed.data.jobId;
        const expiry = setTimeout(() => stages.delete(key), 60000);
        expiry.unref();
      }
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
    active.delete(controller);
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
  for (const controller of active) controller.abort();
  server.close(() => process.exit(0));
});
