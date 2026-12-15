import { recordDiagnostic } from "../audit/diagnostics";
import { failureCategory } from "../audit/failure";
import type { z } from "zod";
import type { TicketingSystemContext } from "./provider";
import { fail } from "../../lib/security";

export class TicketWriteFailure extends Error {
  constructor(
    readonly rejected: boolean,
    readonly reason = "unknown",
  ) {
    super("ticket-write-failed");
  }
}

/** A write is sent exactly once. Unknown outcomes must never be retried automatically. */
export async function ticketingWrite<T>(
  context: TicketingSystemContext,
  path: string,
  schema: z.ZodType<T>,
  provider: "Redmine" | "GitLab" | "GitHub",
  method: "POST" | "PUT" | "PATCH",
  value: unknown,
): Promise<T | undefined> {
  try {
    const response = await fetch(new URL(path, ticketingBase(context.url)), {
      method,
      headers: {
        ...(provider === "GitHub"
          ? {
              Authorization: `Bearer ${context.key}`,
              Accept: "application/vnd.github+json",
              "User-Agent": "ForgIA",
              "X-GitHub-Api-Version": "2022-11-28",
            }
          : {
              [provider === "Redmine" ? "X-Redmine-API-Key" : "PRIVATE-TOKEN"]:
                context.key,
            }),
        "content-type": "application/json",
      },
      body: JSON.stringify(value),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new TicketWriteFailure(
        response.status >= 400 &&
          response.status < 500 &&
          response.status !== 408,
        "http-response",
      );
    }
    if (response.status === 204) return undefined;
    if (!response.body) throw new TicketWriteFailure(false);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) {
        await response.body.cancel().catch(() => undefined);
        throw new TicketWriteFailure(false);
      }
      chunks.push(chunk);
    }
    return schema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  } catch (error) {
    if (error instanceof TicketWriteFailure) throw error;
    throw new TicketWriteFailure(false, failureCategory(error));
  }
}

export function ticketingBase(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return fail(400, "URL del sistema di ticketing non valido.");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    /[\x00-\x20\x7f]/.test(raw) ||
    /%0[ad]/i.test(raw)
  )
    fail(
      400,
      "Inserisci un URL HTTPS senza credenziali, parametri o frammenti.",
    );
  return url.href.replace(/\/+$/, "") + "/";
}

/** Bounded HTTPS GET only. No upstream body, token or URL is included in errors. */
export async function ticketingRequest<T>(
  context: TicketingSystemContext,
  path: string,
  schema: z.ZodType<T>,
  query: Record<string, string>,
  provider: "Redmine" | "GitLab" | "GitHub",
) {
  const url = new URL(path, ticketingBase(context.url));
  for (const [key, value] of Object.entries(query))
    if (value !== "") url.searchParams.set(key, value);
  let status: number | undefined;
  try {
    const response = await fetch(url, {
      headers:
        provider === "GitHub"
          ? {
              Authorization: `Bearer ${context.key}`,
              Accept: "application/vnd.github+json",
              "User-Agent": "ForgIA",
              "X-GitHub-Api-Version": "2022-11-28",
            }
          : {
              [provider === "Redmine" ? "X-Redmine-API-Key" : "PRIVATE-TOKEN"]:
                context.key,
              Accept: "application/json",
            },
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    status = response.status;
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error();
    }
    if (!response.body) throw new Error();
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > 2 * 1024 * 1024) {
        await reader.cancel();
        throw new Error();
      }
      chunks.push(part.value);
    }
    return {
      data: schema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8"))),
      headers: response.headers,
    };
  } catch (error) {
    recordDiagnostic({
      source: "server",
      event: "ticketing-read-failed",
      details: {
        provider,
        reason:
          status && status >= 400 ? "http-response" : failureCategory(error),
        ...(status && status >= 400 ? { status } : {}),
      },
    });
    fail(
      502,
      provider === "Redmine"
        ? "Impossibile consultare Redmine. Controlla connessione, chiave API e permessi."
        : provider === "GitLab"
          ? "Impossibile consultare GitLab. Controlla connessione, token personale e permessi."
          : "Impossibile consultare GitHub. Controlla connessione, token personale, permessi e limiti API.",
    );
  }
}
