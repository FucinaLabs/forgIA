import { setDiagnosticInput } from "../domains/audit/diagnostics";
import { createHash, timingSafeEqual } from "node:crypto";
import {
  createError,
  getHeader,
  getRequestIP,
  getRequestWebStream,
  type H3Event,
} from "h3";
import type { ZodType } from "zod";
import type pg from "pg";
import { getConfig } from "./config";
import { getRootDatabase } from "./database";

export function fail(statusCode: number, message: string): never {
  throw createError({ statusCode, message });
}

export function checkOrigin(event: H3Event) {
  if (getHeader(event, "origin") !== getConfig().url)
    fail(403, "Origine della richiesta non consentita.");
}

export function clientAddress(event: H3Event) {
  // Single trusted reverse proxy: use the last address it appends, never a client-supplied first entry.
  const forwarded =
    getConfig().trustProxy &&
    getHeader(event, "x-forwarded-for")?.split(",").at(-1)?.trim();
  return forwarded || getRequestIP(event) || "unknown";
}

export function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function secretMatches(input: string, expected: string) {
  return timingSafeEqual(
    Buffer.from(digest(input)),
    Buffer.from(digest(expected)),
  );
}

export async function limited(key: string, max: number, seconds = 60) {
  const result = await getRootDatabase().query<{ count: number }>(
    `
    INSERT INTO forgia_rate_limit (key, count, resets_at) VALUES ($1, 1, now() + $2 * interval '1 second')
    ON CONFLICT (key) DO UPDATE SET
      count = CASE WHEN forgia_rate_limit.resets_at <= now() THEN 1 ELSE forgia_rate_limit.count + 1 END,
      resets_at = CASE WHEN forgia_rate_limit.resets_at <= now() THEN EXCLUDED.resets_at ELSE forgia_rate_limit.resets_at END
    RETURNING count`,
    [digest(key), seconds],
  );
  if (result.rows[0]!.count > max)
    fail(429, "Troppi tentativi. Riprova tra qualche minuto.");
}

export async function body<T>(
  event: H3Event,
  schema: ZodType<T>,
  maxBytes = 16 * 1024,
): Promise<T> {
  const input = await jsonBody(event, maxBytes);
  const result = schema.safeParse(input);
  if (!result.success)
    fail(400, "Controlla i dati inseriti e i limiti indicati nei campi.");
  return result.data;
}

/** Bound actual bytes, including chunked requests, before parsing or allocation by a parser. */
export async function readBoundedBody(
  event: H3Event,
  maxBytes: number,
): Promise<Buffer> {
  const contentType = getHeader(event, "content-type")?.split(";")[0]?.trim();
  const headerLength = Number(getHeader(event, "content-length") || 0);
  if (headerLength > maxBytes) {
    setDiagnosticInput(
      event,
      { contentType, sizeBytes: headerLength, maxBytes, truncated: true },
      [{ field: "body", reason: "payload-exceeded-max-bytes" }],
    );
    fail(413, "Richiesta troppo grande.");
  }
  const reader = getRequestWebStream(event)?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader) {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => undefined);
        setDiagnosticInput(
          event,
          { contentType, sizeBytes: size, maxBytes, truncated: true },
          [{ field: "body", reason: "chunked-payload-exceeded-max-bytes" }],
        );
        fail(413, "Richiesta troppo grande.");
      }
      chunks.push(chunk.value);
    }
  }
  return Buffer.concat(chunks);
}

export async function jsonBody(
  event: H3Event,
  maxBytes = 16 * 1024,
): Promise<Record<string, unknown>> {
  checkOrigin(event);
  if (!getHeader(event, "content-type")?.startsWith("application/json"))
    fail(415, "Inviare dati JSON.");
  const raw = await readBoundedBody(event, maxBytes);
  let input: unknown;
  try {
    input = JSON.parse(raw.toString("utf8"));
  } catch {
    setDiagnosticInput(event, { sizeBytes: raw.length, parseError: true }, [
      { field: "body", reason: "invalid-json" },
    ]);
    fail(400, "Dati JSON non validi.");
  }
  if (!input || typeof input !== "object" || Array.isArray(input))
    fail(400, "Inviare un oggetto JSON.");
  setDiagnosticInput(event, input as Record<string, unknown>);
  return input as Record<string, unknown>;
}

export async function audit(
  client: pg.Pool | pg.PoolClient,
  actor: string | null,
  action: string,
  target?: string,
) {
  // Only identifiers and fixed action names: no request bodies, credentials, codes or links.
  await client.query(
    "INSERT INTO forgia_audit (actor_id, action, target_id) VALUES ($1, $2, $3)",
    [actor, action, target || null],
  );
}

export async function auditInstallation(
  client: pg.Pool | pg.PoolClient,
  actor: string | null,
  action: string,
  target?: string,
) {
  await client.query(
    "INSERT INTO public.forgia_installation_audit(actor_id,action,target_id) VALUES($1,$2,$3)",
    [actor, action, target || null],
  );
}
