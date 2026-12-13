import { createI18n, type MessageContext } from "vue-i18n";
import {
  interpolate,
  localeCookieName,
  messageKey,
  messages,
  normalizeLocale,
  type MessageParams,
} from "#shared/i18n/messages";
export default defineNuxtPlugin((nuxt) => {
  const preference = useCookie<string>(localeCookieName, {
    default: () => "it",
    sameSite: "lax",
    maxAge: 31536000,
    path: "/",
  });
  const catalogs: Record<
    "it" | "en",
    Record<string, (context: MessageContext) => string>
  > = { it: {}, en: {} };
  for (const [source, english] of Object.entries(messages)) {
    for (const locale of ["it", "en"] as const)
      catalogs[locale][messageKey(source)] = (context) =>
        interpolate(
          locale === "it" ? source : english,
          Object.fromEntries(
            [
              ...new Set(
                (source.match(/\{\w+\}/g) || []).map((key) => key.slice(1, -1)),
              ),
            ].map((key) => [key, String(context.named(key))]),
          ),
        );
  }
  const i18n = createI18n({
    legacy: false,
    locale: normalizeLocale(preference.value),
    fallbackLocale: "it",
    globalInjection: false,
    messages: catalogs,
    missingWarn: false,
    fallbackWarn: false,
  });
  nuxt.vueApp.use(i18n);
  watch(
    preference,
    (value) => {
      i18n.global.locale.value = normalizeLocale(value);
    },
    { flush: "sync" },
  );
  const tx = (source: string, params: MessageParams = {}) =>
    messages[source] !== undefined
      ? i18n.global.t(messageKey(source), params)
      : interpolate(source, params);
  return {
    provide: {
      tx,
      appLocale: computed({
        get: () => i18n.global.locale.value,
        set: (value) => {
          preference.value = normalizeLocale(value);
        },
      }),
    },
  };
});
