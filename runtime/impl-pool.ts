import { resolve4 } from "node:dns/promises";
import {
  implStepOutputSchema,
  implStreamEventSchema,
  type ImplStepInput,
  type ImplStepOutput,
  type ImplStreamEvent,
} from "./impl-contract.ts";
import {
  dispatchToWorkerPool,
  readRuntimeBearerToken,
} from "./pool-helpers.ts";

const reserved = new Set<string>();

export async function releaseImplSession(_key: string) {}

export async function runImplStep(
  input: ImplStepInput,
  signal: AbortSignal,
  progress: (stage: string) => void = () => {},
  onStream: (event: ImplStreamEvent) => void = () => {},
): Promise<ImplStepOutput> {
  const result = await dispatchToWorkerPool({
    host: process.env.FORGIA_IMPL_WORKER_HOST || "impl-worker",
    port: Number(process.env.FORGIA_IMPL_WORKER_PORT || 4322),
    endpoint: "/step",
    reserved,
    body: JSON.stringify(input),
    signal,
    retryWindowMs: 1500,
    retryDelayMs: 250,
    onStarting: () => {
      progress("starting");
      onStream({ type: "stage", stage: "starting", role: input.role });
    },
    parseStreamEvent: (raw) => {
      const parsed = implStreamEventSchema.safeParse(raw);
      if (parsed.success) {
        if (parsed.data.type === "stage") progress(parsed.data.stage);
        onStream(parsed.data);
      }
    },
    parseResult: (raw) => implStepOutputSchema.parse(raw),
  });
  progress("completed");
  onStream({ type: "stage", stage: "completed", role: input.role });
  return result;
}

export async function probeImplWorkers(signal?: AbortSignal) {
  let token = "";
  try {
    token = await readRuntimeBearerToken();
  } catch {
    return [];
  }
  const host = process.env.FORGIA_IMPL_WORKER_HOST || "impl-worker";
  const port = Number(process.env.FORGIA_IMPL_WORKER_PORT || 4322);
  let addresses: string[] = [];
  try {
    addresses = (await resolve4(host)).sort();
  } catch {
    return [];
  }
  return Promise.all(
    addresses.map(async (address) => {
      try {
        const timeoutSignal = AbortSignal.timeout(1500);
        const combined = signal
          ? AbortSignal.any([signal, timeoutSignal])
          : timeoutSignal;
        const response = await fetch(`http://${address}:${port}/health`, {
          headers: { authorization: `Bearer ${token}` },
          signal: combined,
        });
        if (!response.ok)
          return { address, status: "unreachable" as const, busy: false };
        const payload = (await response.json()) as {
          busy?: boolean;
          stage?: string;
          role?: string;
          stepDurationMs?: number;
          stepsCompleted?: number;
          stepsFailed?: number;
        };
        return {
          address,
          status: "ok" as const,
          busy: Boolean(payload.busy),
          ...(payload.stage ? { stage: payload.stage } : {}),
          ...(payload.role ? { role: payload.role } : {}),
          ...(typeof payload.stepDurationMs === "number"
            ? { stepDurationMs: payload.stepDurationMs }
            : {}),
          ...(typeof payload.stepsCompleted === "number"
            ? { stepsCompleted: payload.stepsCompleted }
            : {}),
          ...(typeof payload.stepsFailed === "number"
            ? { stepsFailed: payload.stepsFailed }
            : {}),
        };
      } catch {
        return { address, status: "unreachable" as const, busy: false };
      }
    }),
  );
}
