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
  const safeRuntimeMessages = [
    "Pi ha superato il tempo disponibile. La risposta è conservata: riprova.",
    "Il turno di intervista non è riuscito. La risposta è conservata: riprova.",
  ];
  if (
    typeof data?.message === "string" &&
    safeRuntimeMessages.includes(data.message)
  )
    return tx(data.message);
  if (typeof data?.code === "string" && messages[data.code])
    return tx(messages[data.code]!);
  if (
    typeof data?.message === "string" &&
    Number(failure?.statusCode || failure?.status || 400) < 500
  )
    return tx(data.message);
  return tx("Operazione non riuscita. Riprova.");
}
