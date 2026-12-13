import { getEffectiveSmtp } from "./smtp";
import { translateMessage, type AppLocale } from "../../shared/i18n/messages";
import nodemailer from "nodemailer";

export async function sendInvitation(
  email: string,
  link: string,
  instanceName: string,
  expiresAt: Date,
  locale: AppLocale = "it",
) {
  const smtp = await getEffectiveSmtp();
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
}
