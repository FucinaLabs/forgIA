import {
  interfaceDensity,
  type InterfaceDensity,
} from "#shared/appearance/density";
import {
  customThemeSchema,
  themeVariables,
  type CustomTheme,
} from "#shared/appearance/themes";
const appearancePalettes = ["mint", "custom"] as const;
export type AppearancePalette = (typeof appearancePalettes)[number];
export function useAppearance() {
  const savedDensity = useCookie<unknown>("forgia-density", {
    default: () => "compact",
    sameSite: "lax",
    maxAge: 31536000,
    path: "/",
  });
  const density = computed({
    get: () => interfaceDensity(savedDensity.value),
    set: (value: InterfaceDensity) => {
      savedDensity.value = interfaceDensity(value);
    },
  });
  const preference = useCookie<string>("forgia-palette", {
    default: () => "mint",
    sameSite: "lax",
    maxAge: 31536000,
    path: "/",
  });
  const saved = useCookie<unknown>("forgia-custom-theme", {
    default: () => null,
    sameSite: "lax",
    maxAge: 31536000,
    path: "/",
  });
  const custom = computed(() => {
    const result = customThemeSchema.safeParse(saved.value);
    return result.success ? result.data : null;
  });
  const palette = computed({
    get: () =>
      appearancePalettes.includes(preference.value as AppearancePalette) &&
      (preference.value !== "custom" || custom.value)
        ? (preference.value as AppearancePalette)
        : "mint",
    set: (value: AppearancePalette) => {
      preference.value = appearancePalettes.includes(value) ? value : "mint";
    },
  });
  const style = computed(() =>
    palette.value === "custom" && custom.value
      ? Object.entries(themeVariables(custom.value))
          .map(([key, value]) => `${key}:${value}`)
          .join(";")
      : "",
  );
  function saveTheme(value: CustomTheme) {
    saved.value = customThemeSchema.parse(value);
    palette.value = "custom";
  }
  return { palette, custom, style, saveTheme, density };
}
