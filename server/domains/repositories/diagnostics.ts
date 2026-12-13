// Only fixed messages leave this boundary. Remote text can contain credentials.
export function gitFailureReason(diagnostic: string) {
  if (/could not resolve (host|proxy)/i.test(diagnostic)) return "dns";
  if (/certificate|SSL certificate|TLS handshake/i.test(diagnostic))
    return "tls";
  if (/redirect|HTTP[^\n]*30[1278]/i.test(diagnostic)) return "redirect";
  if (
    /Authentication failed|Invalid username or token|(?:HTTP[^\n]*401|returned error: 401)|could not read (Username|Password)/i.test(
      diagnostic,
    )
  )
    return "authentication";
  if (
    /repository[^\n]*not found|(?:HTTP[^\n]*40[34]|returned error: 40[34])|access denied|permission denied/i.test(
      diagnostic,
    )
  )
    return "access";
  if (
    /failed to connect|couldn't connect|connection refused|connection timed out|operation timed out/i.test(
      diagnostic,
    )
  )
    return "connection";
  return "unknown";
}
export const gitFailureMessages = {
  branch:
    "Il branch di riferimento non è disponibile su Git. Controlla la configurazione del repository.",
  dns: "Il server Git non è risolvibile. Controlla il nome host e il DNS del server ForgIA.",
  tls: "Il certificato HTTPS del server Git non è verificabile. Controlla la configurazione delle CA del server ForgIA.",
  redirect:
    "Il server Git richiede un reindirizzamento. Inserisci l’URL HTTPS di clonazione definitivo.",
  authentication:
    "Il server Git ha rifiutato l’autenticazione. Controlla token, scadenza e autorizzazioni sul repository.",
  access:
    "Il server Git non concede l’accesso al repository. Controlla URL e autorizzazioni del token.",
  connection:
    "Connessione al server Git non riuscita. Controlla rete e porta del server.",
  timeout: "Il server Git non ha risposto entro il tempo previsto. Riprova.",
  limit: "La risposta del server Git supera il limite consentito.",
  unknown:
    "Impossibile accedere al repository. Controlla URL, credenziali e connessione.",
} as const;
export class GitFailure extends Error {
  constructor(public readonly reason: keyof typeof gitFailureMessages) {
    super("git-operation-failed");
  }
}
