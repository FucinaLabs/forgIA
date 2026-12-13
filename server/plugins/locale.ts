import { getCookie, setHeader } from "h3";
import {
  localeCookieName,
  normalizeLocale,
  translateMessage,
} from "../../shared/i18n/messages";
export default defineNitroPlugin((nitro) => {
  // Errors remain request-scoped; never mutate a process-wide locale or catalog.
  nitro.hooks.hook("error", (error, { event }) => {
    if (
      !event ||
      !("statusCode" in error) ||
      typeof error.statusCode !== "number" ||
      error.statusCode >= 500
    )
      return;
    const locale = normalizeLocale(getCookie(event, localeCookieName));
    error.message = translateMessage(locale, error.message);
    setHeader(event, "Content-Language", locale);
  });
});
