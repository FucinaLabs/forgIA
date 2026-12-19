import { resolve4 } from "node:dns/promises";
import { randomUUID } from "node:crypto";
import {
  interviewOutput,
  runtimeStreamEventSchema,
  type InterviewInput,
  type RuntimeStreamEvent,
} from "./contract.ts";
import {
  dispatchToWorkerPool,
  readRuntimeBearerToken,
} from "./pool-helpers.ts";

const reserved = new Set<string>();
export async function cleanAbandoned() {}
export async function releaseSession(_key: string) {}

export async function runInterview(
  input: InterviewInput,
  signal: AbortSignal,
  progress: (stage: string) => void = () => {},
  onStream: (event: RuntimeStreamEvent) => void = () => {},
) {
  const result = await dispatchToWorkerPool({
    host: "ai-worker",
    port: 4320,
    endpoint: "/turn",
    reserved,
    body: JSON.stringify(input),
    signal,
    retryWindowMs: 400,
    retryDelayMs: 100,
    onStarting: () => {
      progress("starting");
      onStream({ type: "stage", stage: "starting" });
    },
    parseStreamEvent: (raw) => {
      const parsed = runtimeStreamEventSchema.safeParse(raw);
      if (parsed.success) {
        if (parsed.data.type === "stage") progress(parsed.data.stage);
        onStream(parsed.data);
      }
    },
    parseResult: (raw) => interviewOutput.parse(raw),
  });
  progress("completed");
  onStream({ type: "stage", stage: "completed" });
  return { executionId: randomUUID(), ...result };
}

export interface WorkerHealthSnapshot {
  address: string;
  status: "ok" | "unreachable";
  busy: boolean;
  stage?: string;
  turnDurationMs?: number;
  uptimeSeconds?: number;
  turnsCompleted?: number;
  turnsFailed?: number;
  maxToolCalls?: number;
  memory?: {
    rssBytes: number;
    heapUsedBytes: number;
  };
}

export async function probeWorkers(
  signal?: AbortSignal,
): Promise<WorkerHealthSnapshot[]> {
  let token = "";
  try {
    token = await readRuntimeBearerToken();
  } catch {
    return [];
  }
  let addresses: string[] = [];
  try {
    addresses = (await resolve4("ai-worker")).sort();
  } catch {
    return [];
  }
  return Promise.all(
    addresses.map(async (address): Promise<WorkerHealthSnapshot> => {
      try {
        const timeoutSignal = AbortSignal.timeout(1200);
        const combinedSignal = signal
          ? AbortSignal.any([signal, timeoutSignal])
          : timeoutSignal;
        const response = await fetch(`http://${address}:4320/health`, {
          headers: { authorization: `Bearer ${token}` },
          signal: combinedSignal,
        });
        if (!response.ok) {
          return { address, status: "unreachable", busy: false };
        }
        const payload = (await response.json()) as {
          busy?: boolean;
          stage?: string;
          turnDurationMs?: number;
          uptimeSeconds?: number;
          turnsCompleted?: number;
          turnsFailed?: number;
          maxToolCalls?: number;
          memory?: { rssBytes: number; heapUsedBytes: number };
        };
        return {
          address,
          status: "ok",
          busy: Boolean(payload.busy),
          ...(payload.stage ? { stage: payload.stage } : {}),
          ...(typeof payload.turnDurationMs === "number"
            ? { turnDurationMs: payload.turnDurationMs }
            : {}),
          ...(typeof payload.uptimeSeconds === "number"
            ? { uptimeSeconds: payload.uptimeSeconds }
            : {}),
          ...(typeof payload.turnsCompleted === "number"
            ? { turnsCompleted: payload.turnsCompleted }
            : {}),
          ...(typeof payload.turnsFailed === "number"
            ? { turnsFailed: payload.turnsFailed }
            : {}),
          ...(typeof payload.maxToolCalls === "number"
            ? { maxToolCalls: payload.maxToolCalls }
            : {}),
          ...(payload.memory ? { memory: payload.memory } : {}),
        };
      } catch {
        return { address, status: "unreachable", busy: false };
      }
    }),
  );
}
