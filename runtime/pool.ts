import { resolve4 } from "node:dns/promises";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import {
  interviewOutput,
  readJson,
  runtimeStreamEventSchema,
  type InterviewInput,
  type RuntimeStreamEvent,
} from "./contract.ts";
import { runtimeFailureSchema } from "../shared/schemas/ai-errors.ts";
import { RuntimeTurnError } from "./errors.ts";

const reserved = new Set<string>();
export async function cleanAbandoned() {}
export async function releaseSession(_key: string) {}

function handleStreamLine(
  rawLine: string,
  progress: (stage: string) => void,
  onStream: (event: RuntimeStreamEvent) => void,
) {
  let entry: unknown;
  try {
    entry = JSON.parse(rawLine);
  } catch {
    return null;
  }
  if (!entry || typeof entry !== "object") return null;
  if ("stream" in entry) {
    const parsed = runtimeStreamEventSchema.safeParse(
      (entry as { stream: unknown }).stream,
    );
    if (parsed.success) {
      if (parsed.data.type === "stage") progress(parsed.data.stage);
      onStream(parsed.data);
    }
    return null;
  }
  return entry as Record<string, unknown>;
}

async function readWorkerStream(
  body: ReadableStream<Uint8Array>,
  progress: (stage: string) => void,
  onStream: (event: RuntimeStreamEvent) => void,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let terminal: Record<string, unknown> | null = null;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      buffer += decoder.decode(part.value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (!line) continue;
        const found = handleStreamLine(line, progress, onStream);
        if (found) terminal = found;
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      const found = handleStreamLine(buffer, progress, onStream);
      if (found) terminal = found;
    }
  } finally {
    await reader.cancel();
  }
  if (!terminal) throw new Error("worker-output-missing");
  if ("failure" in terminal) {
    const parsedFailure = runtimeFailureSchema.safeParse(terminal.failure);
    throw new RuntimeTurnError(
      parsedFailure.success ? parsedFailure.data : { error: "worker-failed" },
    );
  }
  if (!("result" in terminal)) throw new Error("worker-output-missing");
  return interviewOutput.parse(terminal.result);
}

function waitRetryDelay(signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, 100);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export async function runInterview(
  input: InterviewInput,
  signal: AbortSignal,
  progress: (stage: string) => void = () => {},
  onStream: (event: RuntimeStreamEvent) => void = () => {},
) {
  const token = (
    await readFile(
      process.env.FORGIA_PI_TOKEN_FILE || "/run/secrets/pi-runtime-token",
      "utf8",
    )
  ).trim();
  const addresses = await resolve4("ai-worker");
  const body = JSON.stringify(input);
  const started = Date.now();
  while (!signal.aborted) {
    let sawWorker429 = false;
    for (const address of addresses) {
      if (reserved.has(address)) continue;
      reserved.add(address);
      try {
        progress("starting");
        onStream({ type: "stage", stage: "starting" });
        const response = await fetch(`http://${address}:4320/turn`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body,
          signal,
        });
        // A busy worker has not accepted this turn; no other response is retried.
        if (response.status === 429) {
          sawWorker429 = true;
          await response.body?.cancel();
          continue;
        }
        if (!response.ok) {
          const failure = runtimeFailureSchema.safeParse(
            response.body
              ? await readJson(response.body, 16 * 1024).catch(() => null)
              : null,
          );
          throw new RuntimeTurnError(
            failure.success ? failure.data : { error: "worker-failed" },
          );
        }
        if (!response.body) throw new Error("worker-output-missing");
        const result = await readWorkerStream(
          response.body,
          progress,
          onStream,
        );
        progress("completed");
        onStream({ type: "stage", stage: "completed" });
        return { executionId: randomUUID(), ...result };
      } finally {
        reserved.delete(address);
      }
    }
    if (!sawWorker429 || Date.now() - started >= 400) break;
    await waitRetryDelay(signal);
  }
  throw new Error("runtime-busy");
}
