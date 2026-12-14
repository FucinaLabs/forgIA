import { interviewErrorMessages } from "#shared/schemas/ai-errors";

const messages: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: "Email o password non corretti.",
  INVALID_PASSWORD: "Password non corretta.",
  INVALID_CODE:
    "Codice non valido. Usa la voce ForgIA corretta nell’app autenticatore e verifica che l’orario del dispositivo sia sincronizzato.",
  INVALID_BACKUP_CODE: "Codice di recupero non valido o già utilizzato.",
  INVALID_TWO_FACTOR_COOKIE:
    "La verifica è scaduta. Accedi nuovamente con email e password.",
  TOO_MANY_REQUESTS: "Troppi tentativi. Attendi qualche minuto.",
  ACCOUNT_TEMPORARILY_LOCKED:
    "Troppi codici errati. Attendi 15 minuti prima di riprovare.",
  TOTP_ALREADY_ENABLED:
    "L’autenticatore è già configurato. Accedi con il tuo codice.",
};

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : undefined;
}

export function isAccessError(cause: unknown) {
  const failure = record(cause);
  return [401, 403].includes(Number(failure?.statusCode || failure?.status));
}

export function formatActionError(cause: unknown) {
  const tx = tryUseNuxtApp()?.$tx ?? ((message: string) => message);
  const failure = record(cause);
  const data = record(failure?.data);
  const extra = record(data?.data);
  const safeRuntimeMessages = Object.values(interviewErrorMessages);
  const referenceValue = data?.referenceId ?? extra?.referenceId;
  const referenceId =
    typeof referenceValue === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      referenceValue,
    )
      ? referenceValue
      : undefined;
  const runtimeMessage =
    typeof data?.message === "string" &&
    safeRuntimeMessages.includes(data.message)
      ? data.message
      : undefined;
  if (runtimeMessage) {
    const message = tx(runtimeMessage);
    return referenceId
      ? tx("{value0} (codice di riferimento: {value1})", {
          value0: message,
          value1: referenceId,
        })
      : message;
  }
  if (typeof data?.code === "string" && messages[data.code])
    return tx(messages[data.code]!);
  if (
    typeof data?.message === "string" &&
    Number(failure?.statusCode || failure?.status || 400) < 500
  )
    return tx(data.message);
  const response = record(failure?.response);
  const headers = response?.headers;
  const requestId =
    headers instanceof Headers ? headers.get("X-ForgIA-Request-Id") : null;
  const message = tx("Operazione non riuscita. Riprova.");
  return requestId &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      requestId,
    )
    ? tx("{value0} (codice di riferimento: {value1})", {
        value0: message,
        value1: requestId,
      })
    : message;
}
