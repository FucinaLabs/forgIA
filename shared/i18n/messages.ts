import english from "./en.json";
const supportedLocales = ["it", "en"] as const;
export type AppLocale = (typeof supportedLocales)[number];
export type MessageParams = Record<string, string | number>;
export const localeCookieName = "forgia-language";
export const messages: Readonly<Record<string, string>> = english;
export function normalizeLocale(value: unknown): AppLocale {
  return value === "en" ? "en" : "it";
}
// Stable internal keys keep punctuation in source messages out of Vue I18n paths.
export function messageKey(source: string) {
  let hash = 2166136261;
  for (const c of source) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  return `m${(hash >>> 0).toString(16)}`;
}
export function interpolate(message: string, params: MessageParams = {}) {
  return message.replace(/\{(\w+)\}/g, (placeholder, key: string) =>
    String(params[key] ?? placeholder),
  );
}
export function translateMessage(
  locale: AppLocale,
  source: string,
  params: MessageParams = {},
) {
  return interpolate(
    locale === "en" ? (messages[source] ?? source) : source,
    params,
  );
}

export const localeOptions = [
  { label: "Italiano", value: "it" },
  { label: "English", value: "en" },
];
