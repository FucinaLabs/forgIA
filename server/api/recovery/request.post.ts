import { getCookie } from "h3";
import { z } from "zod";
import {
  localeCookieName,
  normalizeLocale,
} from "../../../shared/i18n/messages";
import { requestSelfServiceRecovery } from "../../domains/access/recovery";
import { getConfig } from "../../lib/config";
import { body, clientAddress, limited } from "../../lib/security";

export default defineEventHandler(async (event) => {
  const input = await body(
    event,
    z
      .object({
        email: z.email().trim().toLowerCase().max(254),
      })
      .strict(),
  );
  await limited(`recovery-ip:${clientAddress(event)}`, 5, 300);
  await limited(`recovery-email:${input.email}`, 3, 900);
  return requestSelfServiceRecovery({
    email: input.email,
    locale: normalizeLocale(getCookie(event, localeCookieName)),
    baseUrl: getConfig().url,
  });
});
