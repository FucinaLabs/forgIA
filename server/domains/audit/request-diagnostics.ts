// A request can contain secrets under arbitrary keys, so only explicit,
// bounded operational fields are copied to diagnostics.
const scalarFields = new Set([
  "revision",
  "page",
  "pageSize",
  "confirmed",
  "retry",
  "isAdmin",
  "enabled",
  "clearPassword",
  "useProjectKnowledge",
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
    "openai-compatible",
  ],
  mode: ["new", "existing", "temporary", "saved"],
};
export function diagnosticPayload(input: Record<string, unknown>) {
  const result: Record<string, boolean | number | string> = {};
  for (const [key, value] of Object.entries(input)) {
    if (
      scalarFields.has(key) &&
      (typeof value === "boolean" ||
        (typeof value === "number" && Number.isFinite(value)))
    )
      result[key] = value;
    if (typeof value === "string" && enumFields[key]?.includes(value))
      result[key] = value;
  }
  return result;
}
export function diagnosticPath(
  route: string | undefined,
  requestPath: string | undefined,
) {
  if (!route || !requestPath) return undefined;
  const template = route.split("/");
  const actual = requestPath.split("?", 1)[0]!.split("/");
  if (actual.length !== template.length) return undefined;
  const parts: string[] = [];
  for (let i = 0; i < template.length; i++) {
    const expected = template[i]!;
    const part = actual[i]!;
    if (expected.startsWith(":")) {
      parts.push(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          part,
        )
          ? part
          : "[redacted]",
      );
    } else if (expected === part && /^[a-zA-Z0-9_.-]*$/.test(part))
      parts.push(part);
    else return undefined;
  }
  return parts.join("/");
}

const safeExceptionNames = new Set([
  "Error",
  "TypeError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "AbortError",
  "TimeoutError",
]);
const safeExceptionMessages = new Set([
  "Il runtime Pi non è configurato.",
  "Collegamento AI non riuscito. Riprova da Integrazioni.",
  "Impossibile consultare Redmine. Controlla connessione, chiave API e permessi.",
  "Impossibile consultare GitLab. Controlla connessione, token personale e permessi.",
  "Impossibile consultare GitHub. Controlla connessione, token personale, permessi e limiti API.",
  "Impossibile consultare Jira. Controlla il collegamento personale e i permessi.",
]);
export function diagnosticException(error: unknown) {
  const chain: { type: string; message?: string }[] = [];
  let current = error;
  for (
    let depth = 0;
    depth < 4 && current && typeof current === "object";
    depth++
  ) {
    const value = current as {
      name?: unknown;
      message?: unknown;
      cause?: unknown;
    };
    const type =
      typeof value.name === "string" && safeExceptionNames.has(value.name)
        ? value.name
        : "Error";
    const message =
      typeof value.message === "string" &&
      safeExceptionMessages.has(value.message)
        ? value.message
        : undefined;
    chain.push({ type, ...(message ? { message } : {}) });
    current = value.cause;
  }
  return chain;
}
