import { z } from "zod";

export const runtimeFailureCodeSchema = z.enum([
  "provider-auth",
  "provider-limit",
  "provider-model",
  "provider-unavailable",
  "provider-error",
  "provider-or-output-failed",
  "credential-required",
  "model-not-supported",
  "base-url-required",
  "reply-missing",
  "reply-repository-required",
  "input-limit",
  "tool-limit",
  "worker-failed",
  "runtime-failed",
  "runtime-timeout",
  "runtime-busy",
]);

export const runtimeFailureDiagnosticsSchema = z.object({
  stopReason: z
    .enum([
      "pending",
      "stop",
      "length",
      "toolUse",
      "error",
      "aborted",
      "deferred",
    ])
    .optional(),
  endTurn: z.boolean().optional(),
  assistantContentKinds: z
    .array(z.enum(["text", "thinking", "toolCall"]))
    .max(3)
    .optional(),
  toolCalls: z
    .array(
      z.enum(["read", "grep", "find", "ls", "fetch_url", "propose_ticket"]),
    )
    .max(512)
    .optional(),
  trace: z
    .array(
      z.object({
        event: z.enum([
          "agent-start",
          "agent-end",
          "turn-start",
          "assistant-end",
          "tool-start",
          "tool-end",
        ]),
        tool: z
          .enum([
            "read",
            "grep",
            "find",
            "ls",
            "fetch_url",
            "propose_ticket",
            "other",
          ])
          .optional(),
        failed: z.boolean().optional(),
        reason: z
          .enum([
            "reply-not-ready",
            "tool-limit",
            "file-not-available",
            "query-invalid",
            "aborted",
            "unknown",
          ])
          .optional(),
        durationMs: z.number().int().nonnegative().max(600000).optional(),
        stopReason: z
          .enum([
            "pending",
            "stop",
            "length",
            "toolUse",
            "error",
            "aborted",
            "deferred",
          ])
          .optional(),
        contentKinds: z
          .array(z.enum(["text", "thinking", "toolCall"]))
          .max(3)
          .optional(),
      }),
    )
    .max(128)
    .optional(),
  exitCode: z.number().int().min(0).max(255).nullable().optional(),
  signal: z
    .enum(["SIGKILL", "SIGTERM", "SIGABRT", "SIGSEGV", "other"])
    .optional(),
  outputExceeded: z.boolean().optional(),
});

// Internal worker transport. Provider text must never be returned to the browser.
export const runtimeFailureSchema = z.object({
  error: runtimeFailureCodeSchema,
  detail: z.string().min(1).max(1000).optional(),
  providerStatus: z.number().int().min(400).max(599).optional(),
  diagnostics: runtimeFailureDiagnosticsSchema.optional(),
});

export const runtimeErrorResponseSchema = z.object({
  error: z.enum(["runtime-failed", "runtime-timeout", "runtime-busy"]),
  code: runtimeFailureCodeSchema.optional(),
  diagnostics: runtimeFailureDiagnosticsSchema.optional(),
  providerStatus: z.number().int().min(400).max(599).optional(),
});

export const interviewErrorMessages = {
  toolLimit:
    "È stato raggiunto il limite di chiamate agli strumenti AI. Riduci l’ambito della richiesta o contatta l’amministratore.",
  generic:
    "Il turno di intervista non è riuscito. Verifica la connessione e i limiti del provider AI; se il problema persiste consulta i log di ForgIA.",
  authentication:
    "Il provider AI ha rifiutato la credenziale o l’accesso. Verifica o ricollega l’account in Integrazioni; se il problema persiste consulta i log di ForgIA.",
  limit:
    "Il provider AI ha raggiunto un limite d’uso o di credito. Controlla consumi e limiti del provider da Integrazioni; se il problema persiste consulta i log di ForgIA.",
  model:
    "Il modello AI non è disponibile o non è accessibile con questo account. Scegli un altro modello in Integrazioni; se il problema persiste consulta i log di ForgIA.",
  unavailable:
    "Il provider AI non è raggiungibile o è temporaneamente indisponibile. Verifica la connessione e riprova; se il problema persiste consulta i log di ForgIA.",
  repositoryRequired:
    "Pi non ha consultato il repository prima di rispondere. Riprova il turno; se il problema persiste, contatta l’amministratore di ForgIA.",
  replyMissing:
    "Il modello AI non ha restituito la risposta nel formato strutturato richiesto. Riprova oppure scegli un altro modello.",
  timeout:
    "Pi ha superato il tempo disponibile. La risposta è conservata: riprova.",
  busy: "Tutti gli agenti AI sono occupati in questo momento. Riprova tra poco.",
};

export function interviewErrorMessage(code: unknown): string {
  switch (code) {
    case "provider-auth":
    case "credential-required":
      return interviewErrorMessages.authentication;
    case "tool-limit":
      return interviewErrorMessages.toolLimit;
    case "provider-limit":
      return interviewErrorMessages.limit;
    case "provider-model":
    case "model-not-supported":
      return interviewErrorMessages.model;
    case "provider-unavailable":
      return interviewErrorMessages.unavailable;
    case "reply-repository-required":
      return interviewErrorMessages.repositoryRequired;
    case "reply-missing":
      return interviewErrorMessages.replyMissing;
    case "runtime-timeout":
      return interviewErrorMessages.timeout;
    case "runtime-busy":
      return interviewErrorMessages.busy;
    default:
      return interviewErrorMessages.generic;
  }
}
