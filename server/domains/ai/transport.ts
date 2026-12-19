import { recordDiagnostic } from "../audit/diagnostics";
import { failureCategory } from "../audit/failure";
import { readFile } from "node:fs/promises";
import { getConfig } from "../../lib/config";
import { fail } from "../../lib/security";
export async function aiRuntime(
  body: unknown,
  cleanup = false,
): Promise<unknown> {
  const started = Date.now();
  const payload =
    body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  const action =
    typeof payload.action === "string" ? payload.action : undefined;
  const provider =
    typeof payload.provider === "string" ? payload.provider : undefined;
  const config = getConfig();
  if (!config.piCoordinatorUrl || !config.piTokenFile) {
    recordDiagnostic({
      source: "server",
      kind: "handled",
      event: cleanup ? "ai-cleanup-failed" : "ai-connection-failed",
      category: "configuration",
      summary: `Runtime Pi non configurato per azione ${action || "auth"}`,
      operation: {
        area: "ai",
        name: cleanup ? "ai.runtime.cleanup" : "ai.runtime.auth",
        step: "config",
        durationMs: Date.now() - started,
      },
      external: {
        service: "pi-coordinator",
        ...(provider ? { provider } : {}),
        operation: action,
      },
      input: {
        fields: {
          ...(action ? { action } : {}),
          ...(provider ? { provider } : {}),
        },
        omitted: [{ field: "credentials", reason: "sensitive-credential" }],
      },
      details: { reason: "configuration" },
    });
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
    if (!response.ok || !response.body) throw new Error("auth-request-failed");
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 96 * 1024) throw new Error("auth-response-limit");
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch (error) {
    const reason =
      status && status >= 400 ? "http-response" : failureCategory(error);
    recordDiagnostic({
      source: "server",
      kind: "handled",
      event: cleanup ? "ai-cleanup-failed" : "ai-connection-failed",
      category: reason,
      summary: `Comunicazione Pi coordinator fallita (${action || "auth"}${provider ? ` · ${provider}` : ""}${status ? ` · HTTP ${status}` : ""})`,
      operation: {
        area: "ai",
        name: cleanup ? "ai.runtime.cleanup" : "ai.runtime.auth",
        step: "coordinator-fetch",
        durationMs: Date.now() - started,
      },
      external: {
        service: "pi-coordinator",
        ...(provider ? { provider } : {}),
        operation: action,
        endpoint: "/auth",
        ...(status && status >= 400 ? { status } : {}),
      },
      input: {
        fields: {
          ...(action ? { action } : {}),
          ...(provider ? { provider } : {}),
        },
        omitted: [
          {
            field: "apiKey/credential/baseUrl",
            reason: "sensitive-credential",
          },
        ],
      },
      extraSecrets: [
        runtimeToken,
        typeof payload.answer === "string" ? payload.answer : "",
        typeof payload.apiKey === "string" ? payload.apiKey : "",
        typeof payload.baseUrl === "string" ? payload.baseUrl : "",
        ...(payload.credential &&
        typeof payload.credential === "object" &&
        !Array.isArray(payload.credential)
          ? [
              typeof (payload.credential as Record<string, unknown>).access ===
              "string"
                ? ((payload.credential as Record<string, unknown>)
                    .access as string)
                : "",
              typeof (payload.credential as Record<string, unknown>).refresh ===
              "string"
                ? ((payload.credential as Record<string, unknown>)
                    .refresh as string)
                : "",
            ]
          : []),
      ],
      error,
      details: {
        reason,
        ...(status && status >= 400 ? { status } : {}),
      },
    });
    fail(502, "Collegamento AI non riuscito. Riprova da Integrazioni.");
  }
}
