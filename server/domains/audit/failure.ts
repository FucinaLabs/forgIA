const tlsCodes = new Set([
  "CERT_HAS_EXPIRED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "CERT_NOT_YET_VALID",
  "CERT_REJECTED",
]);

const connectionCodes = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EPIPE",
  "ECONNABORTED",
  "UND_ERR_SOCKET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ESOCKET",
  "ECONNECTION",
]);

const timeoutCodes = new Set([
  "ETIMEDOUT",
  "ESOCKETTIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);

const filesystemCodes = new Set([
  "ENOENT",
  "EACCES",
  "EPERM",
  "EROFS",
  "ENOSPC",
  "EISDIR",
  "ENOTDIR",
  "EMFILE",
]);

function walkErrorNodes(error: unknown): unknown[] {
  const nodes: unknown[] = [];
  const seen = new Set<unknown>();
  const queue: { value: unknown; depth: number }[] = [
    { value: error, depth: 0 },
  ];
  while (queue.length && nodes.length < 16) {
    const item = queue.shift()!;
    if (!item.value || typeof item.value !== "object" || seen.has(item.value))
      continue;
    seen.add(item.value);
    nodes.push(item.value);
    if (item.depth >= 5) continue;
    const record = item.value as { cause?: unknown; errors?: unknown };
    if (Array.isArray(record.errors)) {
      for (const child of record.errors.slice(0, 6)) {
        queue.push({ value: child, depth: item.depth + 1 });
      }
    }
    if (record.cause !== undefined) {
      queue.push({ value: record.cause, depth: item.depth + 1 });
    }
  }
  return nodes;
}

function isPgSqlState(code: unknown): code is string {
  return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code);
}

// Classify using error types, codes, AggregateError children and causes without trusting raw messages.
export function failureCategory(error: unknown): string {
  const nodes = walkErrorNodes(error);
  for (const current of nodes) {
    const value = current as {
      name?: unknown;
      code?: unknown;
      statusCode?: unknown;
      status?: unknown;
      message?: unknown;
    };
    const code = typeof value.code === "string" ? value.code : "";
    if (
      value.name === "TimeoutError" ||
      timeoutCodes.has(code) ||
      code === "57014"
    )
      return "timeout";
    if (value.name === "AbortError") return "aborted";
    if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "dns";
    if (tlsCodes.has(code) || code.startsWith("ERR_TLS_")) return "tls";
    if (
      connectionCodes.has(code) ||
      code.startsWith("08") ||
      code.startsWith("57P")
    )
      return "connection";
    if (code === "EAUTH" || code.startsWith("28")) return "authentication";
    if (filesystemCodes.has(code)) return "filesystem";
    if (code.startsWith("ERR_CRYPTO_")) return "encryption";
    if (code === "ERR_INVALID_URL") return "configuration";
    if (isPgSqlState(code) || value.name === "DatabaseError") return "database";
    if (value.name === "ZodError") return "validation";
    if (value.name === "SyntaxError") return "invalid-response";
    const httpStatus =
      typeof value.statusCode === "number"
        ? value.statusCode
        : typeof value.status === "number"
          ? value.status
          : undefined;
    if (httpStatus === 401 || httpStatus === 403) return "authentication";
    if (httpStatus === 408 || httpStatus === 504) return "timeout";
    if (httpStatus === 400 || httpStatus === 422) return "validation";
    if (httpStatus !== undefined && httpStatus >= 400 && httpStatus < 500)
      return "http-response";
    if (
      typeof value.message === "string" &&
      /Unsupported state or unable to authenticate data/i.test(value.message)
    )
      return "encryption";
    if (
      value.name === "TypeError" &&
      typeof value.message === "string" &&
      value.message === "fetch failed" &&
      nodes.length === 1
    )
      return "connection";
  }
  for (const current of nodes) {
    const value = current as { name?: unknown };
    if (
      value.name === "TypeError" ||
      value.name === "ReferenceError" ||
      value.name === "RangeError"
    )
      return "internal";
  }
  return "unknown";
}
