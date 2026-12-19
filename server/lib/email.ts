import { getEffectiveSmtp } from "./smtp";
import { translateMessage, type AppLocale } from "../../shared/i18n/messages";
import nodemailer from "nodemailer";

type SmtpSettings = Awaited<ReturnType<typeof getEffectiveSmtp>>;

async function createSmtpTransport(override?: SmtpSettings) {
  const smtp = override ?? (await getEffectiveSmtp());
  if (!smtp.host || !smtp.from) throw new Error("SMTP non configurato.");
  const transport = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    requireTLS: !smtp.secure,
    auth: smtp.user ? { user: smtp.user, pass: smtp.password } : undefined,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
    logger: false,
    debug: false,
  });
  return { smtp, transport };
}

export async function sendInvitation(
  email: string,
  link: string,
  instanceName: string,
  expiresAt: Date,
  locale: AppLocale = "it",
  smtpOverride?: SmtpSettings,
) {
  const { smtp, transport } = await createSmtpTransport(smtpOverride);
  try {
    await transport.sendMail({
      from: smtp.from,
      to: email,
      subject: translateMessage(locale, "Invito a {instanceName} su ForgIA", {
        instanceName,
      }),
      text: translateMessage(
        locale,
        "Sei stato invitato a {instanceName}.\n\nAccetta l'invito: {link}\n\nL'invito è personale, utilizzabile una sola volta e scade il {expiresAt}. Per accedere dovrai configurare un'app autenticatore.\n\nSe non ti aspettavi questo invito, ignora il messaggio.",
        { instanceName, link, expiresAt: expiresAt.toISOString() },
      ),
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  } finally {
    transport.close();
  }
}

export async function sendRecoveryEmail(
  email: string,
  link: string,
  instanceName: string,
  expiresAt: Date,
  resetMfa: boolean,
  locale: AppLocale = "it",
  smtpOverride?: SmtpSettings,
) {
  const { smtp, transport } = await createSmtpTransport(smtpOverride);
  const bodyKey = resetMfa
    ? "È stato generato un link per reimpostare password e autenticazione a due fattori su {instanceName}.\n\nCompleta il recupero: {link}\n\nIl link è personale, utilizzabile una sola volta e scade il {expiresAt}. Al termine dovrai configurare una nuova app autenticatore.\n\nSe non hai richiesto questa operazione, contatta un amministratore."
    : "È stato richiesto il recupero della password per il tuo account su {instanceName}.\n\nImposta una nuova password: {link}\n\nIl link è personale, utilizzabile una sola volta e scade il {expiresAt}.\n\nSe non hai richiesto questa operazione, puoi ignorare questo messaggio.";
  try {
    await transport.sendMail({
      from: smtp.from,
      to: email,
      subject: translateMessage(
        locale,
        "Recupero accesso a {instanceName} su ForgIA",
        { instanceName },
      ),
      text: translateMessage(locale, bodyKey, {
        instanceName,
        link,
        expiresAt: expiresAt.toISOString(),
      }),
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  } finally {
    transport.close();
  }
}
