import type { ZodType } from "zod";
export function useAppLocale() {
  const { $tx: tx, $appLocale: locale } = useNuxtApp();
  function localizedSchema(schema: ZodType) {
    return {
      "~standard": {
        version: 1 as const,
        vendor: "forgia",
        validate: (value: unknown) => {
          const result = schema.safeParse(value);
          return result.success
            ? { value: result.data }
            : {
                issues: result.error.issues.map((issue) => ({
                  path: issue.path,
                  message: tx(
                    issue.message.startsWith("Invalid") ||
                      issue.message.startsWith("Too ")
                      ? "Controlla questo campo."
                      : issue.message,
                  ),
                })),
              };
        },
      },
    };
  }
  function formatDate(value: string) {
    return (
      new Intl.DateTimeFormat(locale.value === "en" ? "en-GB" : "it-IT", {
        dateStyle: "short",
        timeStyle: "short",
        timeZone: "UTC",
      }).format(new Date(value)) + " UTC"
    );
  }
  function formatTime(value: string) {
    return new Intl.DateTimeFormat(locale.value === "en" ? "en-GB" : "it-IT", {
      timeStyle: "short",
      timeZone: "UTC",
    }).format(new Date(value));
  }
  return { tx, locale, localizedSchema, formatDate, formatTime };
}
