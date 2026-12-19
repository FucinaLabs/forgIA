import type {
  DiagnosticCause,
  DiagnosticDatabase,
  DiagnosticError,
  DiagnosticInput,
  DiagnosticOmittedField,
  DiagnosticStackFrame,
} from "../../../shared/types/diagnostics";

const sensitiveKeyPattern =
  /^(?:password|passwd|pass|token|access_?token|refresh_?token|id_?token|api_?key|secret|client_?secret|bootstrap_?token|authorization|cookie|set-cookie|backup_?codes?|totp_?uri|otp|totp|recovery_?code|credential|credentials|private_?key|key)$/i;

const freeTextOrPiiKeys = new Set([
  "email",
  "description",
  "content",
  "topic",
  "answer",
  "draftAnswer",
  "editedAnswer",
  "proposal",
  "history",
  "messages",
  "prompt",
  "text",
  "notes",
  "comments",
  "file",
  "archive",
  "url",
  "redirectUri",
  "baseUrl",
  "name",
  "title",
]);

const scalarFields = new Set([
  "revision",
  "page",
  "pageSize",
  "confirmed",
  "retry",
  "isAdmin",
  "isInstallationAdmin",
  "isProjectAdmin",
  "enabled",
  "clearPassword",
  "useProjectKnowledge",
  "contextOnly",
  "acceptAvailableCopy",
  "isDefault",
  "secure",
  "port",
  "resetMfa",
  "direct",
  "credentialOnly",
  "index",
  "invitationTtlHours",
  "sizeBytes",
  "maxBytes",
  "truncated",
  "parseError",
  "hasEmail",
  "hasToken",
  "hasPassword",
  "hasApiKey",
  "useOrganizationKnowledge",
]);

const uuidFields = new Set([
  "id",
  "clientId",
  "projectId",
  "connectionId",
  "systemId",
  "targetId",
  "personId",
  "interviewId",
  "repositoryId",
  "invitationId",
  "attachmentId",
  "knowledgeId",
  "organizationId",
  "companyId",
  "requestId",
  "roleId",
]);

const safeShortIdentifierFields = new Set([
  "model",
  "referenceBranch",
  "externalProject",
  "issueTypeId",
  "roleId",
  "filenameExtension",
  "mimeType",
  "contentType",
]);

const enumFields: Record<string, readonly string[]> = {
  action: [
    "start",
    "cancel",
    "poll",
    "connectKey",
    "configure",
    "delete",
    "create",
    "update",
    "publish",
    "proposal",
    "check",
    "answer",
    "turn",
    "propose",
    "editAnswer",
    "model",
    "credential",
    "disconnect",
    "sync",
  ],
  provider: [
    "redmine",
    "github",
    "gitlab",
    "jira",
    "openai-codex",
    "anthropic",
    "github-copilot",
    "openai",
    "google",
    "opencode",
    "openai-compatible",
    "fixture",
  ],
  mode: ["new", "existing", "temporary", "saved", "user", "role"],
  delivery: ["link", "email"],
  scope: ["company", "installation", "organization", "project"],
  roleScope: ["installation", "company", "project"],
  visibility: ["public", "private"],
  credentialMode: ["temporary", "saved"],
  kind: ["file", "link", "image", "text", "multipart", "project", "client"],
  state: ["active", "archived", "trash", "ready", "question", "proposal"],
  category: [
    "architecture",
    "domain",
    "guidelines",
    "operations",
    "glossary",
    "other",
  ],
};

const sensitiveQueryParams = new Set([
  "token",
  "access_token",
  "refresh_token",
  "id_token",
  "api_key",
  "apikey",
  "key",
  "secret",
  "client_secret",
  "password",
  "passwd",
  "pass",
  "auth",
  "authorization",
  "code",
  "state",
  "session",
  "sig",
  "signature",
  "cookie",
  "otp",
  "totp",
  "backup",
  "recovery",
]);

const safeQueryParams = new Set([
  "page",
  "pageSize",
  "scope",
  "kind",
  "action",
  "provider",
  "mode",
  "statusId",
  "connectionId",
  "from",
  "to",
  "retry",
  "delivery",
  "revision",
]);

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sanitizeUrlInText(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const hasCreds = Boolean(parsed.username || parsed.password);
    parsed.username = "";
    parsed.password = "";
    if (parsed.search) {
      const next = new URLSearchParams();
      for (const [k, v] of parsed.searchParams.entries()) {
        if (sensitiveQueryParams.has(k.toLowerCase())) {
          next.set(k, "[redacted]");
        } else if (v.length > 48 || /^[A-Za-z0-9+/_=-]{24,}$/.test(v)) {
          next.set(k, "[redacted]");
        } else {
          next.set(k, v);
        }
      }
      const query = next.toString();
      parsed.search = query ? `?${query}` : "";
    }
    if (parsed.hash) {
      parsed.hash = "#[redacted]";
    }
    return hasCreds
      ? parsed.href.replace("://", "://[redacted]@")
      : parsed.href;
  } catch {
    return "[url-redacted]";
  }
}

export function sanitizeDiagnosticText(
  raw: string,
  extraSecrets: readonly string[] = [],
  maxLength = 500,
): string {
  const preLimit = Math.max(maxLength * 8, 8192);
  let text = raw.length > preLimit ? raw.slice(0, preLimit) : raw;
  const secrets = extraSecrets.filter((value) => value.length >= 4);
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    const variants = new Set<string>([secret]);
    const jsonEscaped = JSON.stringify(secret).slice(1, -1);
    if (jsonEscaped) variants.add(jsonEscaped);
    try {
      variants.add(encodeURIComponent(secret));
    } catch {
      /* Invalid surrogate pairs still match literally. */
    }
    for (const variant of variants) {
      text = text.split(variant).join("[redacted]");
    }
  }
  let keyStart = text.search(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i);
  while (keyStart !== -1) {
    const keyEndMatch = text
      .slice(keyStart)
      .match(/-----END [A-Z0-9 ]*PRIVATE KEY-----/i);
    text = keyEndMatch
      ? `${text.slice(0, keyStart)}[private-key-redacted]${text.slice(keyStart + keyEndMatch.index! + keyEndMatch[0].length)}`
      : `${text.slice(0, keyStart)}[private-key-redacted]`;
    keyStart = text.search(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i);
  }
  text = text
    .replace(
      /\b(?:postgres(?:ql)?|mysql|mariadb|redis|amqps?|smtps?|git\+https?|git\+ssh|ssh|git|mongodb(?:\+srv)?|ftps?|wss?|ldaps?|https?):\/\/[^\s<>"')\]]+/gi,
      (match) => sanitizeUrlInText(match),
    )
    .replace(/\botpauth:\/\/[^\s<>"')\]]+/gi, "otpauth://[redacted]")
    .replace(
      /\b(?:Bearer|Basic|Digest|Negotiate|NTLM|OAuth|Token|ApiKey)\s+[^\s,;'"}\]]+/gi,
      "[redacted]",
    )
    .replace(
      /\b(?:api[_-]?key|x-api-key|x-auth-token|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|bootstrap[_-]?token|db[_-]?password|smtp[_-]?pass(?:word)?|passphrase|session[_-]?id|csrf|authorization|cookie|set-cookie|x-redmine-api-key|private[_-]?token|password|passwd|secret|totp[_-]?uri|backup[_-]?codes|recovery[_-]?code|code[_-]?verifier|token)["']?\s*[:=]\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}\]]+)/gi,
      "credential=[redacted]",
    )
    .replace(
      /\b(?:sk-(?:live_|test_)?[A-Za-z0-9_-]{8,}|oc_(?:sk|at)_[A-Za-z0-9_-]{6,}|AIza[A-Za-z0-9_-]{12,}|ATATT3[A-Za-z0-9_=-]{10,}|AKIA[0-9A-Z]{16}|ya29\.[A-Za-z0-9_-]{12,}|SG\.[A-Za-z0-9_-]{12,}|npm_[A-Za-z0-9]{12,}|pypi-[A-Za-z0-9_-]{12,}|hf_[A-Za-z0-9]{12,}|gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,}|glpat-[A-Za-z0-9_-]{8,}|xox[baprs]-[A-Za-z0-9-]{8,})\b/g,
      "[redacted]",
    )
    .replace(
      /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
      "[jwt-redacted]",
    )
    .replace(/\bKey\s*\(([^)]+)\)=\([^)]*\)/gi, "Key ($1)=([redacted])")
    .replace(
      /\bFailing row contains\s*\([^)]*\)/gi,
      "Failing row contains ([redacted])",
    )
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[email]")
    .replace(
      /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();
  if (text.length > maxLength) {
    return `${text.slice(0, Math.max(0, maxLength - 1))}…`;
  }
  return text;
}

function sanitizeSafeIdentifier(
  value: string,
  maxLength = 120,
): string | undefined {
  const cleaned = sanitizeDiagnosticText(value, [], maxLength);
  if (!cleaned || cleaned === "[redacted]") return undefined;
  return cleaned;
}

export function diagnosticInputDetails(
  input: Record<string, unknown>,
  extraOmitted: DiagnosticOmittedField[] = [],
): DiagnosticInput {
  const fields: Record<string, string | number | boolean | null> = {};
  const omitted: DiagnosticOmittedField[] = [...extraOmitted];
  const seenOmitted = new Set(extraOmitted.map((item) => item.field));
  const addOmitted = (field: string, reason: string) => {
    if (seenOmitted.has(field) || omitted.length >= 24) return;
    seenOmitted.add(field);
    omitted.push({ field, reason });
  };
  let fieldCount = 0;
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    if (sensitiveKeyPattern.test(key)) {
      addOmitted(key, "sensitive-credential");
      continue;
    }
    if (freeTextOrPiiKeys.has(key)) {
      addOmitted(
        key,
        key === "email"
          ? "pii-omitted"
          : key === "file" || key === "archive"
            ? "binary-or-archive"
            : "free-text-or-url",
      );
      continue;
    }
    if (fieldCount >= 24) {
      addOmitted(key, "field-limit-exceeded");
      continue;
    }
    if (
      scalarFields.has(key) &&
      (typeof value === "boolean" ||
        (typeof value === "number" && Number.isFinite(value)))
    ) {
      fields[key] = value;
      fieldCount++;
      continue;
    }
    if (typeof value === "string" && enumFields[key]?.includes(value)) {
      fields[key] = value;
      fieldCount++;
      continue;
    }
    if (
      uuidFields.has(key) &&
      typeof value === "string" &&
      uuidPattern.test(value)
    ) {
      fields[key] = value;
      fieldCount++;
      continue;
    }
    if (
      safeShortIdentifierFields.has(key) &&
      typeof value === "string" &&
      value.length <= 120 &&
      /^[a-zA-Z0-9_./:-]+$/.test(value)
    ) {
      const safe = sanitizeSafeIdentifier(value, 120);
      if (safe) {
        fields[key] = safe;
        fieldCount++;
      } else {
        addOmitted(key, "sanitized-out");
      }
      continue;
    }
    if (
      key === "ai" &&
      value &&
      typeof value === "object" &&
      !Array.isArray(value)
    ) {
      const nested = value as Record<string, unknown>;
      if (
        typeof nested.provider === "string" &&
        enumFields.provider?.includes(nested.provider)
      ) {
        fields.aiProvider = nested.provider;
        fieldCount++;
      }
      if (
        typeof nested.model === "string" &&
        nested.model.length <= 120 &&
        /^[a-zA-Z0-9_./:-]+$/.test(nested.model)
      ) {
        const safeModel = sanitizeSafeIdentifier(nested.model, 120);
        if (safeModel) {
          fields.aiModel = safeModel;
          fieldCount++;
        }
      }
      continue;
    }
    addOmitted(key, "not-allowlisted");
  }
  return {
    fields,
    ...(omitted.length ? { omitted } : {}),
  };
}

// Remove unused legacy exports; diagnosticInputDetails and diagnosticErrorDetails are the canonical APIs.

function isSafeStaticOrIdSegment(segment: string): boolean {
  if (!segment) return true;
  if (uuidPattern.test(segment)) return true;
  if (segment.length > 32) return false;
  if (/^[a-f0-9]{20,}$/i.test(segment)) return false;
  // Reject base64url/random tokens (mixed case/digits/underscore/hyphen of significant length).
  if (segment.length >= 20 && /[0-9]/.test(segment) && /[A-Za-z]/.test(segment))
    return false;
  return /^[a-z][a-z0-9_.-]*$/.test(segment);
}

export function diagnosticPath(
  route: string | undefined,
  requestPath: string | undefined,
) {
  if (!requestPath) return undefined;
  const rawPathname = requestPath.split("?", 1)[0] || "/";
  const actual = rawPathname.split("/");
  if (route) {
    const template = route.split("/");
    const hasCatchAll = template.some(
      (part) => part === "**" || part.startsWith("[..."),
    );
    if (actual.length === template.length) {
      const parts: string[] = [];
      let matched = true;
      for (let i = 0; i < template.length; i++) {
        const expected = template[i]!;
        const part = actual[i]!;
        if (expected.startsWith(":") || expected.startsWith("[")) {
          parts.push(uuidPattern.test(part) ? part : "[redacted]");
        } else if (expected === "**") {
          parts.push(isSafeStaticOrIdSegment(part) ? part : "[redacted]");
        } else if (expected === part && /^[a-zA-Z0-9_.-]*$/.test(part)) {
          parts.push(part);
        } else {
          matched = false;
          break;
        }
      }
      if (matched) return parts.join("/");
      return undefined;
    } else if (hasCatchAll) {
      return actual
        .slice(0, 16)
        .map((part) => (isSafeStaticOrIdSegment(part) ? part : "[redacted]"))
        .join("/");
    } else {
      return undefined;
    }
  }
  return actual
    .slice(0, 16)
    .map((part) => (isSafeStaticOrIdSegment(part) ? part : "[redacted]"))
    .join("/");
}

function parseSafeQueryValue(
  value: string,
): string | number | boolean | undefined {
  if (value === "true" || value === "false") return value === "true";
  if (/^\d+$/.test(value) && Number.isSafeInteger(Number(value)))
    return Number(value);
  if (value.length <= 80 && /^[a-zA-Z0-9_.:-]+$/.test(value))
    return sanitizeDiagnosticText(value, [], 80);
  return undefined;
}

export function diagnosticQuery(requestPath: string | undefined): {
  query?: Record<string, string | number | boolean>;
  omitted: DiagnosticOmittedField[];
} {
  if (!requestPath) return { omitted: [] };
  const idx = requestPath.indexOf("?");
  if (idx === -1) return { omitted: [] };
  const params = new URLSearchParams(requestPath.slice(idx + 1));
  const query: Record<string, string | number | boolean> = {};
  const omitted: DiagnosticOmittedField[] = [];
  const omit = (field: string, reason: string) => {
    if (omitted.length < 12) omitted.push({ field, reason });
  };
  let count = 0;
  for (const [key, value] of params.entries()) {
    if (sensitiveQueryParams.has(key.toLowerCase())) {
      omit(`query.${key}`, "sensitive-query-param");
      continue;
    }
    if (!safeQueryParams.has(key)) {
      omit(
        `query.${key}`,
        key === "q" ? "search-query-omitted" : "not-allowlisted",
      );
      continue;
    }
    if (count >= 12) continue;
    const parsed = parseSafeQueryValue(value);
    if (parsed === undefined) {
      omit(`query.${key}`, "unsafe-query-value");
      continue;
    }
    query[key] = parsed;
    count++;
  }
  return {
    ...(Object.keys(query).length ? { query } : {}),
    omitted,
  };
}

const depFramePattern =
  /(?:^|[/\\])(node_modules\/(?:@[^/\s]+\/)?[^/\s]+\/[a-zA-Z0-9_./-]+\.(?:mjs|cjs|js|ts))(?:\?[^:\s)]*)?:(\d{1,7}):(\d{1,7})/;
const outputFramePattern =
  /(?:^|[/\\])(\.output\/server\/[a-zA-Z0-9_./-]+\.(?:mjs|cjs|js|ts))(?:\?[^:\s)]*)?:(\d{1,7}):(\d{1,7})/;
const nuxtDevFramePattern =
  /(?:^|[/\\])(\.nuxt\/dev\/[a-zA-Z0-9_./-]+\.(?:mjs|cjs|js|ts))(?:\?[^:\s)]*)?:(\d{1,7}):(\d{1,7})/;
const sourceFramePattern =
  /(?:^|[/\\])((?:server|app|shared|runtime)\/[a-zA-Z0-9_./-]+\.(?:mjs|cjs|js|ts))(?:\?[^:\s)]*)?:(\d{1,7}):(\d{1,7})/;

function extractFnName(line: string): string | undefined {
  const match = line.match(
    /^\s*at\s+(?:async\s+)?([a-zA-Z0-9_.$<>[\]-]+)\s+\(/,
  );
  if (!match) return undefined;
  const fn = match[1]!;
  if (fn.length > 64) return fn.slice(0, 64);
  return fn;
}

export function extractSafeFrames(stack: unknown): {
  stackStatus: DiagnosticError["stackStatus"];
  frames: DiagnosticStackFrame[];
} {
  if (typeof stack !== "string" || !stack.trim()) {
    return { stackStatus: "no-stack", frames: [] };
  }
  const lines = stack.slice(0, 16384).split("\n").slice(1, 50);
  const appFrames: DiagnosticStackFrame[] = [];
  const depFrames: DiagnosticStackFrame[] = [];
  for (const line of lines) {
    const depMatch = line.match(depFramePattern);
    if (depMatch) {
      if (depFrames.length < 8) {
        const fn = extractFnName(line);
        depFrames.push({
          location: `${depMatch[1]}:${depMatch[2]}:${depMatch[3]}`,
          ...(fn ? { fn } : {}),
          origin: "dependency",
        });
      }
      continue;
    }
    const appMatch =
      line.match(outputFramePattern) ??
      line.match(nuxtDevFramePattern) ??
      line.match(sourceFramePattern);
    if (appMatch && appFrames.length < 16) {
      const fn = extractFnName(line);
      appFrames.push({
        location: `${appMatch[1]}:${appMatch[2]}:${appMatch[3]}`,
        ...(fn ? { fn } : {}),
        origin: "app",
      });
    }
  }
  const frames = [...appFrames, ...depFrames].slice(0, 20);
  const stackStatus: DiagnosticError["stackStatus"] = appFrames.length
    ? "captured"
    : "app-frames-unavailable";
  return { stackStatus, frames };
}

function safeIdentifier(value: unknown, maxLength = 64): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  const trimmed = value.trim();
  if (!/^[a-zA-Z0-9_.:$-]{1,64}$/.test(trimmed)) return undefined;
  return trimmed.slice(0, maxLength);
}

export function extractDatabaseError(
  error: unknown,
): DiagnosticDatabase | undefined {
  const seen = new Set<unknown>();
  const queue: { node: unknown; depth: number }[] = [{ node: error, depth: 0 }];
  let visited = 0;
  while (queue.length && visited < 16) {
    const entry = queue.shift()!;
    const current = entry.node;
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    if (entry.depth > 5) continue;
    seen.add(current);
    visited++;
    const value = current as Record<string, unknown>;
    const code = safeIdentifier(value.code, 16);
    const isPg =
      value.name === "DatabaseError" ||
      (code !== undefined && /^[0-9A-Z]{5}$/.test(code)) ||
      typeof value.routine === "string" ||
      typeof value.constraint === "string";
    if (isPg) {
      const db: DiagnosticDatabase = {
        ...(code ? { code } : {}),
        ...(safeIdentifier(value.severity, 24)
          ? { severity: safeIdentifier(value.severity, 24) }
          : {}),
        ...(safeIdentifier(value.schema, 64)
          ? { schema: safeIdentifier(value.schema, 64) }
          : {}),
        ...(safeIdentifier(value.table, 64)
          ? { table: safeIdentifier(value.table, 64) }
          : {}),
        ...(safeIdentifier(value.column, 64)
          ? { column: safeIdentifier(value.column, 64) }
          : {}),
        ...(safeIdentifier(value.constraint, 64)
          ? { constraint: safeIdentifier(value.constraint, 64) }
          : {}),
        ...(safeIdentifier(value.routine, 64)
          ? { routine: safeIdentifier(value.routine, 64) }
          : {}),
      };
      if (Object.keys(db).length) return db;
    }
    if (Array.isArray(value.errors)) {
      for (const child of value.errors.slice(0, 6)) {
        queue.push({ node: child, depth: entry.depth + 1 });
      }
    }
    if (value.cause !== undefined) {
      queue.push({ node: value.cause, depth: entry.depth + 1 });
    }
  }
  return undefined;
}

export function diagnosticErrorDetails(
  error: unknown,
  extraSecrets: readonly string[] = [],
): DiagnosticError {
  if (!error || typeof error !== "object") {
    return {
      name: "Error",
      ...(typeof error === "string" && error.trim()
        ? { message: sanitizeDiagnosticText(error, extraSecrets, 300) }
        : {}),
      stackStatus: "no-stack",
    };
  }
  const top = error as Record<string, unknown>;
  const name = safeIdentifier(top.name, 64) || "Error";
  const rawMessage = typeof top.message === "string" ? top.message : "";
  const message = rawMessage
    ? sanitizeDiagnosticText(rawMessage, extraSecrets, 500)
    : undefined;
  const code = safeIdentifier(top.code, 48);
  const syscall = safeIdentifier(top.syscall, 32);
  const statusCode =
    typeof top.statusCode === "number" && Number.isInteger(top.statusCode)
      ? top.statusCode
      : typeof top.status === "number" && Number.isInteger(top.status)
        ? top.status
        : undefined;
  const { stackStatus, frames } = extractSafeFrames(top.stack);

  const causes: DiagnosticCause[] = [];
  const seen = new Set<unknown>([error]);
  const queue: unknown[] = [];
  if (Array.isArray(top.errors)) queue.push(...top.errors.slice(0, 5));
  if (top.cause !== undefined) queue.push(top.cause);

  while (queue.length && causes.length < 6) {
    const current = queue.shift();
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    const val = current as Record<string, unknown>;
    const causeName = safeIdentifier(val.name, 64) || "Error";
    const causeMsg =
      typeof val.message === "string" && val.message.trim()
        ? sanitizeDiagnosticText(val.message, extraSecrets, 400)
        : undefined;
    const causeCode = safeIdentifier(val.code, 48);
    const causeSyscall = safeIdentifier(val.syscall, 32);
    const causeStatus =
      typeof val.statusCode === "number" && Number.isInteger(val.statusCode)
        ? val.statusCode
        : typeof val.status === "number" && Number.isInteger(val.status)
          ? val.status
          : undefined;
    const causeFrames = extractSafeFrames(val.stack).frames;
    causes.push({
      name: causeName,
      ...(causeMsg ? { message: causeMsg } : {}),
      ...(causeCode ? { code: causeCode } : {}),
      ...(causeStatus !== undefined ? { statusCode: causeStatus } : {}),
      ...(causeSyscall ? { syscall: causeSyscall } : {}),
      ...(causeFrames.length ? { frames: causeFrames.slice(0, 8) } : {}),
    });
    if (Array.isArray(val.errors)) queue.push(...val.errors.slice(0, 4));
    if (val.cause !== undefined) queue.push(val.cause);
  }

  return {
    name,
    ...(message ? { message } : {}),
    ...(code ? { code } : {}),
    ...(statusCode !== undefined ? { statusCode } : {}),
    ...(syscall ? { syscall } : {}),
    stackStatus,
    ...(frames.length ? { frames } : {}),
    ...(causes.length ? { causes } : {}),
  };
}
