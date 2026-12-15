import { recordDiagnostic } from "../audit/diagnostics";
import { failureCategory } from "../audit/failure";
import { readFile } from "node:fs/promises";
import { getConfig } from "../../lib/config";
import { fail } from "../../lib/security";
export async function aiRuntime(
  body: unknown,
  cleanup = false,
): Promise<unknown> {
  const config = getConfig();
  if (!config.piCoordinatorUrl || !config.piTokenFile) {
    recordDiagnostic({
      source: "server",
      event: cleanup ? "ai-cleanup-failed" : "ai-connection-failed",
      details: { reason: "configuration" },
    });
    fail(503, "Il runtime Pi non è configurato.");
  }
  let status: number | undefined;
  try {
    const token = (await readFile(config.piTokenFile, "utf8")).trim();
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
    recordDiagnostic({
      source: "server",
      event: cleanup ? "ai-cleanup-failed" : "ai-connection-failed",
      details: {
        reason:
          status && status >= 400 ? "http-response" : failureCategory(error),
        ...(status && status >= 400 ? { status } : {}),
      },
    });
    fail(502, "Collegamento AI non riuscito. Riprova da Integrazioni.");
  }
}
