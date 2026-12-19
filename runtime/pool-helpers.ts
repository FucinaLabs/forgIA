import { resolve4 } from "node:dns/promises";
import { readFile } from "node:fs/promises";
import { readJson } from "./contract.ts";
import { runtimeFailureSchema } from "../shared/schemas/ai-errors.ts";
import { RuntimeTurnError } from "./errors.ts";

export function waitAbortableDelay(
  signal: AbortSignal,
  ms: number,
): Promise<void> {
  return new Promise<void>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export async function readRuntimeBearerToken(): Promise<string> {
  return (
    await readFile(
      process.env.FORGIA_PI_TOKEN_FILE || "/run/secrets/pi-runtime-token",
      "utf8",
    )
  ).trim();
}

export async function readNdjsonWorkerStream<TOutput>(params: {
  body: ReadableStream<Uint8Array>;
  parseStreamEvent: (raw: unknown) => void;
  parseResult: (raw: unknown) => TOutput;
}): Promise<TOutput> {
  const reader = params.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let terminal: Record<string, unknown> | null = null;
  const handleLine = (rawLine: string) => {
    let entry: unknown;
    try {
      entry = JSON.parse(rawLine);
    } catch {
      return;
    }
    if (!entry || typeof entry !== "object") return;
    if ("stream" in entry) {
      params.parseStreamEvent((entry as { stream: unknown }).stream);
      return;
    }
    terminal = entry as Record<string, unknown>;
  };
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      buffer += decoder.decode(part.value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (line) handleLine(line);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) handleLine(buffer);
  } finally {
    await reader.cancel();
  }
  if (!terminal) throw new Error("worker-output-missing");
  const term = terminal as Record<string, unknown>;
  if ("failure" in term) {
    const parsedFailure = runtimeFailureSchema.safeParse(term.failure);
    throw new RuntimeTurnError(
      parsedFailure.success ? parsedFailure.data : { error: "worker-failed" },
    );
  }
  if (!("result" in term)) throw new Error("worker-output-missing");
  return params.parseResult(term.result);
}

export async function dispatchToWorkerPool<TOutput>(params: {
  host: string;
  port: number;
  endpoint: string;
  reserved: Set<string>;
  body: string;
  signal: AbortSignal;
  retryWindowMs: number;
  retryDelayMs: number;
  onStarting: () => void;
  parseStreamEvent: (raw: unknown) => void;
  parseResult: (raw: unknown) => TOutput;
}): Promise<TOutput> {
  const token = await readRuntimeBearerToken();
  const addresses = await resolve4(params.host);
  const started = Date.now();
  while (!params.signal.aborted) {
    let sawWorker429 = false;
    for (const address of addresses) {
      if (params.reserved.has(address)) continue;
      params.reserved.add(address);
      try {
        params.onStarting();
        const response = await fetch(
          `http://${address}:${params.port}${params.endpoint}`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
            },
            body: params.body,
            signal: params.signal,
          },
        );
        // A busy worker has not accepted this request; no other response is retried.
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
        return await readNdjsonWorkerStream({
          body: response.body,
          parseStreamEvent: params.parseStreamEvent,
          parseResult: params.parseResult,
        });
      } finally {
        params.reserved.delete(address);
      }
    }
    if (!sawWorker429 || Date.now() - started >= params.retryWindowMs) break;
    await waitAbortableDelay(params.signal, params.retryDelayMs);
  }
  throw new Error("runtime-busy");
}
