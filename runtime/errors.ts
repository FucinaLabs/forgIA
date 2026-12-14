import {
  runtimeFailureCodeSchema,
  runtimeFailureDiagnosticsSchema,
  runtimeFailureSchema,
} from "../shared/schemas/ai-errors.ts";
import type { z } from "zod";

type Failure = z.infer<typeof runtimeFailureSchema>;
type FailureDiagnostics = z.infer<typeof runtimeFailureDiagnosticsSchema>;
interface TurnCredentials {
  apiKey: string;
  credential?: { access: string; refresh: string };
  baseUrl?: string;
}

export class RuntimeTurnError extends Error {
  readonly failure: Failure;
  constructor(failure: Failure) {
    super(failure.error);
    this.failure = failure;
  }
}

// Only this wrapper identifies text emitted by a provider's failed message event.
export class ProviderMessageError extends Error {}

export class ReplyMissingError extends Error {
  readonly diagnostics: FailureDiagnostics;

  constructor(diagnostics: FailureDiagnostics) {
    super("reply-missing");
    this.diagnostics = diagnostics;
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function redactTurnCredentials(
  raw: string,
  credentials?: TurnCredentials,
): string {
  let text = raw;
  const secrets = [
    credentials?.apiKey,
    credentials?.credential?.access,
    credentials?.credential?.refresh,
    credentials?.baseUrl,
  ].filter((value): value is string => !!value);
  // Match supplied credentials regardless of vendor prefix, before truncation.
  for (const secret of secrets.sort((a, b) => b.length - a.length)) {
    const variants = new Set([secret, JSON.stringify(secret).slice(1, -1)]);
    try {
      variants.add(encodeURIComponent(secret));
    } catch {
      /* Invalid Unicode still matches literally. */
    }
    for (const value of variants) text = text.split(value).join("[redacted]");
  }
  return text;
}

export function sanitizeDiagnostic(
  raw: string,
  credentials?: TurnCredentials,
): string {
  const text = redactTurnCredentials(raw, credentials);
  return text
    .replace(/https?:\/\/[^\s<>"')]+/gi, "[url]")
    .replace(/\b(?:Bearer|Basic)\s+[^\s,;"'}]+/gi, "[redacted]")
    .replace(
      /\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|password|client[_-]?secret|token)["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;}\]]+)/gi,
      "credential=[redacted]",
    )
    .replace(
      /\b(?:sk-[A-Za-z0-9_-]+|oc_(?:sk|at)_[A-Za-z0-9_-]+|AIza[A-Za-z0-9_-]+|gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)\b/g,
      "[redacted]",
    )
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 1000);
}

function providerMessage(raw: string) {
  // Extract the error envelope, never request bodies, headers, stacks or prompts.
  const start = raw.indexOf("{");
  if (start >= 0) {
    try {
      const payload = record(JSON.parse(raw.slice(start)));
      const error = record(payload?.error) ?? payload;
      const message =
        typeof error?.message === "string"
          ? error.message
          : typeof payload?.error === "string"
            ? payload.error
            : "";
      return {
        message:
          message.split(/\r?\n/, 1)[0]?.split(/[\[{]/, 1)[0]?.trim() ?? "",
        kind: [error?.code, error?.type]
          .filter((v) => typeof v === "string")
          .join(" "),
        status:
          typeof error?.code === "number"
            ? error.code
            : (error?.status ?? payload?.status),
      };
    } catch {
      // Do not log a partial JSON body after an otherwise useful status prefix.
      return {
        message: raw.slice(0, start).trim(),
        kind: "",
        status: undefined,
      };
    }
  }
  return {
    message:
      raw.split(
        /\r?\n|\[|\b(?:request body|request headers|headers|payload|prompt|messages)\s*[:=]/i,
        1,
      )[0] ?? "",
    kind: "",
    status: undefined,
  };
}

export function workerFailure(
  error: unknown,
  credentials?: TurnCredentials,
): Failure {
  if (!(error instanceof Error)) return { error: "provider-or-output-failed" };
  if (error instanceof ReplyMissingError)
    return { error: "reply-missing", diagnostics: error.diagnostics };
  const known = runtimeFailureCodeSchema.safeParse(error.message);
  if (known.success) return { error: known.data };
  // Huge/malformed errors may include payloads; do not carry them into diagnostics.
  if (error.message.length > 65536) return { error: "provider-error" };
  // Redact before extracting or shortening text, so even unusual keys stay whole.
  const extracted = providerMessage(
    redactTurnCredentials(error.message, credentials),
  );
  const info = record(error);
  const statusValue = info?.status ?? info?.statusCode ?? extracted.status;
  const prefixStatus = error.message.match(/^(?:Error:\s*)?([45]\d{2})\b/);
  const status = Number(statusValue ?? prefixStatus?.[1]);
  const providerStatus =
    Number.isInteger(status) && status >= 400 && status <= 599
      ? status
      : undefined;
  const message = sanitizeDiagnostic(extracted.message, credentials);
  const hint = `${extracted.kind} ${message}`;
  let code: Failure["error"] = "provider-error";
  if (
    providerStatus === 402 ||
    providerStatus === 429 ||
    /insufficient[_ -]?quota|quota.*(?:exceed|exhaust|reach)|(?:credit|balance).*(?:exhaust|insufficient|deplet)|freeusagelimit|(?:usage|rate)[_ -]?limit|resource_exhausted/i.test(
      hint,
    )
  )
    code = "provider-limit";
  else if (
    providerStatus === 401 ||
    providerStatus === 403 ||
    /authentication[_ -]?error|invalid[_ -]?(?:api[_ -]?key|token)|incorrect api key|unauthorized|permission_denied/i.test(
      hint,
    )
  )
    code = "provider-auth";
  else if (
    /model[_ -]?(?:not[_ -]?found|not[_ -]?supported)|model.*(?:does not exist|not available|not supported|do not have access)/i.test(
      hint,
    )
  )
    code = "provider-model";
  else if (
    (providerStatus !== undefined && providerStatus >= 500) ||
    /fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|overloaded[_ -]?error|service unavailable/i.test(
      hint,
    )
  )
    code = "provider-unavailable";
  if (
    !(error instanceof ProviderMessageError) &&
    !providerStatus &&
    code === "provider-error"
  )
    return { error: "provider-or-output-failed" };
  return {
    error: code,
    ...(message ? { detail: message } : {}),
    ...(providerStatus ? { providerStatus } : {}),
  };
}
