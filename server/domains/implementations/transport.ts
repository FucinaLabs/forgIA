import { readFile } from "node:fs/promises";
import { getConfig } from "../../lib/config";
import { recordDiagnostic } from "../audit/diagnostics";
import { failureCategory } from "../audit/failure";
import {
  implStepInputSchema,
  implStepOutputSchema,
  type ImplStepInput,
  type ImplStepOutput,
} from "../../../shared/schemas/implementations";
import { runtimeErrorResponseSchema } from "../../../shared/schemas/ai-errors";

async function readRuntimeToken(): Promise<string> {
  const tokenFile = getConfig().piTokenFile;
  if (!tokenFile) throw new Error("runtime-token-missing");
  const token = (await readFile(tokenFile, "utf8")).trim();
  if (token.length < 32) throw new Error("runtime-token-invalid");
  return token;
}

export class ImplRuntimeError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status = 502) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

export async function executeImplStep(
  input: ImplStepInput,
  signal: AbortSignal,
): Promise<ImplStepOutput> {
  const config = getConfig();
  const baseUrl = config.implementation.coordinatorUrl;
  if (!baseUrl) {
    throw new ImplRuntimeError("provider-unavailable", 503);
  }
  const token = await readRuntimeToken();
  const started = Date.now();
  try {
    const response = await fetch(new URL("/step", baseUrl), {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(implStepInputSchema.parse(input)),
      redirect: "error",
      signal,
    });
    if (!response.ok) {
      const raw = await response.json().catch(() => null);
      const parsed = runtimeErrorResponseSchema.safeParse(raw);
      const code = parsed.success
        ? (parsed.data.code ?? parsed.data.error)
        : response.status === 429
          ? "runtime-busy"
          : response.status === 504
            ? "runtime-timeout"
            : "worker-failed";
      throw new ImplRuntimeError(code, response.status);
    }
    const payload = await response.json();
    return implStepOutputSchema.parse(payload);
  } catch (error) {
    if (error instanceof ImplRuntimeError) throw error;
    const code = signal.aborted ? "runtime-timeout" : "provider-unavailable";
    recordDiagnostic({
      source: "server",
      kind: "handled",
      referenceId: input.implementationId,
      event: "impl-step-transport-failed",
      category: failureCategory(error),
      summary: `Step ${input.role} verso impl-coordinator fallito`,
      operation: {
        area: "ai",
        name: "implementation.step",
        step: input.role,
        targetType: "implementation",
        targetId: input.implementationId,
        durationMs: Date.now() - started,
      },
      external: {
        service: "impl-coordinator",
        provider: input.provider,
        operation: input.role,
      },
      extraSecrets: [token, input.apiKey, input.baseUrl ?? ""],
      error,
    });
    throw new ImplRuntimeError(code, signal.aborted ? 504 : 502);
  }
}

export async function abortImplStep(stepId: string): Promise<void> {
  const baseUrl = getConfig().implementation.coordinatorUrl;
  if (!baseUrl) return;
  try {
    const token = await readRuntimeToken();
    await fetch(new URL(`/abort/${stepId}`, baseUrl), {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    /* Best-effort abort; scheduler loop also checks cancel_requested. */
  }
}

export async function releaseImplRuntimeSession(
  sessionKey: string,
): Promise<boolean> {
  const baseUrl = getConfig().implementation.coordinatorUrl;
  if (!baseUrl) return false;
  try {
    const token = await readRuntimeToken();
    const response = await fetch(new URL(`/release/${sessionKey}`, baseUrl), {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function openImplStepStream(
  stepId: string,
  signal: AbortSignal,
): Promise<Response | null> {
  const baseUrl = getConfig().implementation.coordinatorUrl;
  if (!baseUrl) return null;
  try {
    const token = await readRuntimeToken();
    const response = await fetch(new URL(`/stream/${stepId}`, baseUrl), {
      headers: { authorization: `Bearer ${token}` },
      redirect: "error",
      signal,
    });
    return response.ok ? response : null;
  } catch {
    return null;
  }
}
