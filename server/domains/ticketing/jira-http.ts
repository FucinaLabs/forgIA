import { recordDiagnostic } from "../audit/diagnostics";
import { failureCategory } from "../audit/failure";
import type { z } from "zod";
import type { TicketingSystemContext } from "./provider";
import { TicketWriteFailure } from "./http";
import { fail } from "../../lib/security";

export function jiraBase(raw: string): string {
  try {
    const url = new URL(raw);
    if (
      url.protocol !== "https:" ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/" ||
      !/^[a-z0-9-]+\.atlassian\.net$/i.test(url.hostname)
    )
      throw new Error();
    return url.origin + "/";
  } catch {
    return fail(
      400,
      "Inserisci l’URL del sito Jira Cloud, ad esempio https://organizzazione.atlassian.net.",
    );
  }
}

// Test-only fixture: it cannot be enabled against the installation database.
export const jiraFetch: typeof fetch = (input, options) => {
  let target = String(input);
  if (
    process.env.FORGIA_JIRA_TEST_FIXTURE === "1" &&
    process.env.DATABASE_URL &&
    new URL(process.env.DATABASE_URL).pathname === "/forgia_test"
  ) {
    const url = new URL(target);
    if (["auth.atlassian.com", "api.atlassian.com"].includes(url.hostname))
      target = `https://git-fixture:9443/jira-fixture/${url.hostname}${url.pathname}${url.search}`;
  }
  return fetch(target, options);
};

export async function jiraJson<T>(
  response: Response,
  schema: z.ZodType<T>,
  max = 2 * 1024 * 1024,
): Promise<T> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("jira-response-failed");
  }
  let size = 0;
  const chunks: Uint8Array[] = [];
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > max) throw new Error("jira-response-limit");
    chunks.push(chunk);
  }
  return schema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
}

export async function jiraRequest<T>(
  context: TicketingSystemContext,
  path: string,
  schema: z.ZodType<T>,
  query: Record<string, string> = {},
  write?: { method: "POST" | "PUT"; value: unknown },
): Promise<T | undefined> {
  const started = Date.now();
  const url = new URL(path, context.apiUrl);
  if (
    url.origin !== "https://api.atlassian.com" ||
    !/^\/ex\/jira\/[a-f0-9-]{36}\/rest\/api\/3\//.test(url.pathname)
  )
    fail(400, "Collegamento Jira non valido.");
  for (const [key, value] of Object.entries(query))
    if (value) url.searchParams.set(key, value);
  const endpoint = path
    .split("?", 1)[0]!
    .split("/")
    .slice(0, 8)
    .map((part) => (/^\d+$/.test(part) ? ":id" : part))
    .join("/")
    .slice(0, 120);
  let status: number | undefined;
  try {
    const response = await jiraFetch(url.href, {
      method: write?.method ?? "GET",
      headers: {
        authorization: `Bearer ${context.key}`,
        accept: "application/json",
        ...(write ? { "content-type": "application/json" } : {}),
      },
      ...(write ? { body: JSON.stringify(write.value) } : {}),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    status = response.status;
    if (write && !response.ok) {
      await response.body?.cancel();
      throw new TicketWriteFailure(
        response.status >= 400 &&
          response.status < 500 &&
          ![408, 429].includes(response.status),
        "http-response",
        response.status,
        endpoint,
      );
    }
    if (write && response.status === 204) return undefined;
    return await jiraJson(response, schema);
  } catch (error) {
    if (write)
      throw error instanceof TicketWriteFailure
        ? error
        : new TicketWriteFailure(
            false,
            failureCategory(error),
            status,
            endpoint,
            error,
          );
    const reason =
      status && status >= 400 ? "http-response" : failureCategory(error);
    recordDiagnostic({
      source: "server",
      kind: "handled",
      event: "ticketing-read-failed",
      category: reason,
      summary: `Lettura ticketing Jira su ${endpoint} non riuscita${status ? ` (HTTP ${status})` : ""}: ${reason}`,
      operation: {
        area: "ticketing",
        name: "ticketing.read",
        step: endpoint,
        durationMs: Date.now() - started,
      },
      external: {
        service: "ticketing",
        provider: "Jira",
        endpoint,
        host: "api.atlassian.com",
        ...(status && status >= 400 ? { status } : {}),
      },
      input: {
        fields: { provider: "jira" },
        omitted: [
          { field: "credentials/headers", reason: "sensitive-credential" },
          { field: "responseBody", reason: "untrusted-external-response" },
        ],
      },
      extraSecrets: [context.key],
      error,
      details: {
        provider: "Jira",
        reason,
        ...(status && status >= 400 ? { status } : {}),
      },
    });
    return fail(
      502,
      "Impossibile consultare Jira. Controlla il collegamento personale e i permessi.",
    );
  }
}
