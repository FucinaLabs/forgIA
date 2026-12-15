import { getCookie } from "h3";
import { z } from "zod";
import {
  localeCookieName,
  normalizeLocale,
} from "../../../../../shared/i18n/messages";
import { adminRecoverPerson } from "../../../../domains/access/recovery";
import { getConfig } from "../../../../lib/config";
import { currentSession, requireAdmin } from "../../../../lib/identity";
import { body, fail, limited } from "../../../../lib/security";

export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  const session = await currentSession(event);
  if (session?.preview)
    fail(403, "Torna al tuo account per modificare la sicurezza.");
  const id = z.uuid().safeParse(getRouterParam(event, "id"));
  if (!id.success || !event.context.organization?.id)
    fail(400, "Persona o organizzazione non valida.");
  const input = await body(
    event,
    z
      .object({
        mode: z.enum(["reset-mfa", "password-link", "full-link"]),
        delivery: z.enum(["link", "email"]).default("link"),
      })
      .strict(),
  );
  await limited(`admin-recovery:${actor.id}`, 20, 60);
  return adminRecoverPerson({
    actorId: actor.id,
    companyId: event.context.organization.id,
    personId: id.data,
    mode: input.mode,
    delivery: input.delivery,
    locale: normalizeLocale(getCookie(event, localeCookieName)),
    baseUrl: getConfig().url,
  });
});
