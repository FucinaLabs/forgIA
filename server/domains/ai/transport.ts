import { aiProviderSchema, aiCatalogLimits } from "../../../shared/schemas/ai";
import { recordDiagnostic } from "../audit/diagnostics";
import { failureCategory } from "../audit/failure";
import { readFile } from "node:fs/promises";
import { getConfig } from "../../lib/config";
import { fail } from "../../lib/security";

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function reportFailure(
  body: unknown,
  cleanup: boolean,
  started: number,
  reason: string,
  transport?: {
    status?: number;
    token: string;
    error: unknown;
  },
) {
  const payload = isRecord(body) ? body : {};
  const credentials = isRecord(payload.credential) ? payload.credential : {};
  const action =
    typeof payload.action === "string" &&
    ["start", "poll", "answer", "cancel", "resolve", "models"].includes(
      payload.action,
    )
      ? payload.action
      : undefined;
  const provider = aiProviderSchema.safeParse(payload.provider).data;
  const status = transport?.status;
  const http = status && status >= 400 ? { status } : {};
  const fields = {
    ...(action ? { action } : {}),
    ...(provider ? { provider } : {}),
  };
  recordDiagnostic({
    source: "server",
    kind: "handled",
    event: cleanup ? "ai-cleanup-failed" : "ai-connection-failed",
    category: reason,
    summary: transport
      ? `Comunicazione Pi coordinator fallita (${action || "auth"}${provider ? ` · ${provider}` : ""}${status ? ` · HTTP ${status}` : ""})`
      : `Runtime Pi non configurato per azione ${action || "auth"}`,
    operation: {
      area: "ai",
      name: cleanup ? "ai.runtime.cleanup" : "ai.runtime.auth",
      step: transport ? "coordinator-fetch" : "config",
      durationMs: Date.now() - started,
    },
    external: {
      service: "pi-coordinator",
      provider,
      operation: action,
      endpoint: "/auth",
      ...http,
    },
    input: {
      fields,
      omitted: [
        {
          field: "apiKey/credential/baseUrl/answer",
          reason: "sensitive-credential",
        },
      ],
    },
    extraSecrets: [
      transport?.token,
      payload.answer,
      payload.apiKey,
      payload.baseUrl,
      credentials.access,
      credentials.refresh,
    ].filter(
      (value): value is string => typeof value === "string" && value.length > 0,
    ),
    // After headers, parsing and stream errors may include bytes from new
    // credentials. Request-side redaction cannot know those values.
    error: status === undefined ? transport?.error : undefined,
    details: { reason, ...http },
  });
}

export async function aiRuntime(
  body: unknown,
  cleanup = false,
): Promise<unknown> {
  const started = Date.now();
  const config = getConfig();
  if (!config.piCoordinatorUrl || !config.piTokenFile) {
    reportFailure(body, cleanup, started, "configuration");
    fail(503, "Il runtime Pi non è configurato.");
  }
  let status: number | undefined;
  let runtimeToken = "";
  try {
    runtimeToken = (await readFile(config.piTokenFile, "utf8")).trim();
    const token = runtimeToken;
    if (token.length < 32) throw new Error("token-invalid");
    const response = await fetch(new URL("/auth", config.piCoordinatorUrl), {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(25000),
    });
    status = response.status;
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error("auth-request-failed");
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > aiCatalogLimits.responseBytes)
        throw new Error("auth-response-limit");
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch (error) {
    const reason =
      status && status >= 400 ? "http-response" : failureCategory(error);
    reportFailure(body, cleanup, started, reason, {
      status,
      token: runtimeToken,
      error,
    });
    fail(502, "Collegamento AI non riuscito. Riprova da Integrazioni.");
  }
}
