// Classify only allowlisted properties; exception messages and causes may contain secrets.
export function failureCategory(error: unknown): string {
  let current: unknown = error;
  for (
    let depth = 0;
    depth < 4 && current && typeof current === "object";
    depth++
  ) {
    const value = current as {
      name?: unknown;
      code?: unknown;
      cause?: unknown;
    };
    if (value.name === "TimeoutError" || value.code === "ETIMEDOUT")
      return "timeout";
    if (value.name === "AbortError") return "aborted";
    if (value.code === "ENOTFOUND" || value.code === "EAI_AGAIN") return "dns";
    if (
      value.code === "ECONNREFUSED" ||
      value.code === "ECONNRESET" ||
      value.code === "UND_ERR_SOCKET" ||
      value.code === "EHOSTUNREACH" ||
      value.code === "ENETUNREACH"
    )
      return "connection";
    if (value.code === "EAUTH") return "authentication";
    if (
      typeof value.code === "string" &&
      [
        "CERT_HAS_EXPIRED",
        "DEPTH_ZERO_SELF_SIGNED_CERT",
        "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
        "ERR_TLS_CERT_ALTNAME_INVALID",
      ].includes(value.code)
    )
      return "tls";
    if (value.code === "ESOCKET" || value.code === "ECONNECTION")
      return "connection";
    if (value.name === "SyntaxError") return "invalid-response";
    current = value.cause;
  }
  return "unknown";
}
