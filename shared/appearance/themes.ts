import { z } from "zod";
const hexColor = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .transform((value) => value.toLowerCase());
export const customThemeSchema = z
  .object({
    sidebar: hexColor,
    selected: hexColor,
    accent: hexColor,
    background: hexColor,
  })
  .strict();
export type CustomTheme = z.infer<typeof customThemeSchema>;
export interface ThemePreset {
  id: string;
  name: string;
  mode: "light" | "dark";
  colors: CustomTheme;
}
// Keep surfaces related in hue and use an offset accent, with separate lightness
// ranges for light and dark themes. All outputs are plain six-digit RGB colors.
function hsl(hue: number, saturation: number, lightness: number): string {
  const s = saturation / 100;
  const l = lightness / 100;
  const chroma = (1 - Math.abs(2 * l - 1)) * s;
  const segment = (((hue % 360) + 360) % 360) / 60;
  const x = chroma * (1 - Math.abs((segment % 2) - 1));
  const rgb =
    segment < 1
      ? [chroma, x, 0]
      : segment < 2
        ? [x, chroma, 0]
        : segment < 3
          ? [0, chroma, x]
          : segment < 4
            ? [0, x, chroma]
            : segment < 5
              ? [x, 0, chroma]
              : [chroma, 0, x];
  return `#${rgb
    .map((value) =>
      Math.round((value + l - chroma / 2) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

export function randomTheme(
  mode: "light" | "dark",
  random: () => number = Math.random,
): CustomTheme {
  const dark = mode === "dark";
  const hue = () => Math.floor(random() * 360);
  const between = (min: number, max: number) => min + random() * (max - min);
  const background = hsl(
    hue(),
    between(18, 45),
    between(dark ? 6 : 92, dark ? 15 : 98),
  );
  const sidebarHue = hue();
  const sidebar = hsl(
    sidebarHue,
    between(22, 55),
    between(dark ? 13 : 82, dark ? 24 : 91),
  );
  let selected = hsl(
    sidebarHue + between(-80, 80),
    between(35, 65),
    between(dark ? 42 : 55, dark ? 55 : 68),
  );
  let accent = hsl(
    hue(),
    between(55, 85),
    between(dark ? 82 : 14, dark ? 94 : 25),
  );
  if (contrast(sidebar, selected) < 1.3) selected = foreground(sidebar);
  if (contrast(background, accent) < 4.5) accent = foreground(background);
  return { sidebar, selected, accent, background };
}

export const themePresets: ThemePreset[] = [
  {
    id: "grafite",
    name: "Grafite",
    mode: "dark",
    colors: {
      sidebar: "#18181b",
      selected: "#34343b",
      accent: "#a1a1aa",
      background: "#101012",
    },
  },
  {
    id: "cobalto",
    name: "Cobalto",
    mode: "dark",
    colors: {
      sidebar: "#172338",
      selected: "#29466c",
      accent: "#82b1ff",
      background: "#101827",
    },
  },
  {
    id: "petrolio",
    name: "Petrolio",
    mode: "dark",
    colors: {
      sidebar: "#132b2e",
      selected: "#235052",
      accent: "#5dd4c4",
      background: "#101c1e",
    },
  },
  {
    id: "foresta",
    name: "Foresta",
    mode: "dark",
    colors: {
      sidebar: "#1b2b23",
      selected: "#304d3b",
      accent: "#91c9a3",
      background: "#131c17",
    },
  },
  {
    id: "ametista",
    name: "Ametista",
    mode: "dark",
    colors: {
      sidebar: "#251f35",
      selected: "#44345f",
      accent: "#bba0f2",
      background: "#181420",
    },
  },
  {
    id: "bronzo",
    name: "Bronzo",
    mode: "dark",
    colors: {
      sidebar: "#2c241e",
      selected: "#503b2c",
      accent: "#ddb48b",
      background: "#1c1714",
    },
  },
  {
    id: "scoria",
    name: "Scoria",
    mode: "dark",
    colors: {
      sidebar: "#3b1b26",
      selected: "#743344",
      accent: "#ffb15c",
      background: "#211319",
    },
  },
  {
    id: "aurora",
    name: "Aurora",
    mode: "dark",
    colors: {
      sidebar: "#102e3c",
      selected: "#1c5367",
      accent: "#eaa5ff",
      background: "#101f2b",
    },
  },
  {
    id: "terminale",
    name: "Terminale",
    mode: "dark",
    colors: {
      sidebar: "#242b12",
      selected: "#475522",
      accent: "#d1f756",
      background: "#171b11",
    },
  },
  {
    id: "porcellana",
    name: "Porcellana",
    mode: "light",
    colors: {
      sidebar: "#edeff2",
      selected: "#d8dde5",
      accent: "#414b5c",
      background: "#fafafc",
    },
  },
  {
    id: "cielo",
    name: "Cielo",
    mode: "light",
    colors: {
      sidebar: "#e9eff9",
      selected: "#c8daf8",
      accent: "#2457a7",
      background: "#f6f8fc",
    },
  },
  {
    id: "acquamarina",
    name: "Acquamarina",
    mode: "light",
    colors: {
      sidebar: "#e2efed",
      selected: "#c1dfda",
      accent: "#176d65",
      background: "#f5faf9",
    },
  },
  {
    id: "salvia",
    name: "Salvia",
    mode: "light",
    colors: {
      sidebar: "#e5ebe2",
      selected: "#cbddc8",
      accent: "#386747",
      background: "#f7f9f5",
    },
  },
  {
    id: "lavanda",
    name: "Lavanda",
    mode: "light",
    colors: {
      sidebar: "#ede8f6",
      selected: "#dcd0f1",
      accent: "#6946a3",
      background: "#faf8fd",
    },
  },
  {
    id: "sabbia",
    name: "Sabbia",
    mode: "light",
    colors: {
      sidebar: "#eee6da",
      selected: "#e5d2ba",
      accent: "#8b5631",
      background: "#faf7f2",
    },
  },
  {
    id: "meriggio",
    name: "Meriggio",
    mode: "light",
    colors: {
      sidebar: "#183d33",
      selected: "#2d6452",
      accent: "#a03417",
      background: "#f7e5cb",
    },
  },
  {
    id: "riso",
    name: "Riso",
    mode: "light",
    colors: {
      sidebar: "#f7d5e4",
      selected: "#e9aad0",
      accent: "#173f8a",
      background: "#fff3e8",
    },
  },
  {
    id: "ghiacciaio",
    name: "Ghiacciaio",
    mode: "light",
    colors: {
      sidebar: "#112b49",
      selected: "#235781",
      accent: "#6534ab",
      background: "#dceff7",
    },
  },
];
function luminance(hex: string) {
  const rgb = hex
    .slice(1)
    .match(/.{2}/g)!
    .map((value) => parseInt(value, 16) / 255)
    .map((value) =>
      value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
    );
  return rgb[0]! * 0.2126 + rgb[1]! * 0.7152 + rgb[2]! * 0.0722;
}
export function contrast(a: string, b: string) {
  const x = luminance(a),
    y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
export function foreground(background: string) {
  return contrast(background, "#ffffff") >= contrast(background, "#000000")
    ? "#ffffff"
    : "#000000";
}
function mix(a: string, b: string, amount: number) {
  return (
    "#" +
    [0, 1, 2]
      .map((index) =>
        Math.round(
          parseInt(a.slice(1 + index * 2, 3 + index * 2), 16) * (1 - amount) +
            parseInt(b.slice(1 + index * 2, 3 + index * 2), 16) * amount,
        )
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}
/** Raise contrast by mixing only derived roles, never rewriting user inputs. */
function readable(candidate: string, background: string, minimum = 4.5) {
  if (contrast(candidate, background) >= minimum) return candidate;
  const target = foreground(background);
  for (let step = 1; step <= 100; step++) {
    const result = mix(candidate, target, step / 100);
    if (contrast(result, background) >= minimum) return result;
  }
  return target;
}
function readableOn(candidate: string, backgrounds: string[], minimum = 4.5) {
  const target = foreground(backgrounds[0]!);
  for (let step = 0; step <= 100; step++) {
    const value = mix(candidate, target, step / 100);
    if (backgrounds.every((bg) => contrast(value, bg) >= minimum)) return value;
  }
  return target;
}
export function themeVariables(input: CustomTheme): Record<string, string> {
  const colors = customThemeSchema.parse(input),
    text = foreground(colors.background);
  const surface = (amount: number) => {
    const value = mix(colors.background, text, amount);
    return contrast(value, text) >= 4.5
      ? value
      : mix(colors.background, foreground(text), amount);
  };
  const panel = surface(0.025),
    raised = surface(0.06),
    inputSurface = surface(0.1),
    surfaces = [colors.background, panel, raised, inputSurface];
  const onAccent = foreground(colors.accent);
  const accentCandidate = mix(colors.background, colors.accent, 0.1);
  const accentSurface =
    contrast(text, accentCandidate) >= 4.5
      ? accentCandidate
      : colors.background;
  let hover = mix(colors.accent, onAccent, 0.08);
  if (contrast(onAccent, hover) < 4.5) hover = colors.accent;
  const values: Record<string, string> = {
    "--forgia-bg": colors.background,
    "--forgia-panel": panel,
    "--forgia-raised": raised,
    "--forgia-input": inputSurface,
    "--forgia-sidebar": colors.sidebar,
    "--forgia-selected": readable(colors.selected, colors.sidebar, 3),
    "--forgia-sidebar-text": foreground(colors.sidebar),
    "--forgia-selected-text": foreground(
      readable(colors.selected, colors.sidebar, 3),
    ),
    "--forgia-text": text,
    "--forgia-muted": readableOn(mix(colors.background, text, 0.65), surfaces),
    "--forgia-border": mix(colors.background, text, 0.22),
    "--forgia-border-strong": readableOn(
      mix(colors.background, text, 0.5),
      surfaces,
      3,
    ),
    "--forgia-primary": colors.accent,
    "--forgia-primary-hover": hover,
    "--forgia-on-primary": onAccent,
    "--forgia-link": readableOn(colors.accent, [...surfaces, accentSurface]),
    "--forgia-sidebar-link": readable(colors.accent, colors.sidebar),
    "--forgia-accent-surface": accentSurface,
    "--forgia-accent-border": readable(colors.accent, raised, 3),
    "--ds-hover": surface(0.08),
    "--ds-pressed": surface(0.12),
    "--ds-disabled-bg": raised,
    "--ds-disabled-text": readable(mix(colors.background, text, 0.55), raised),
    "--ds-placeholder": readable(
      mix(colors.background, text, 0.6),
      colors.background,
    ),
    "--ds-nav-hover": mix(colors.sidebar, foreground(colors.sidebar), 0.08),
    "--ds-focus": readable(colors.accent, colors.background, 3),
    "--ds-selection-bg": colors.selected,
    "--ds-selection-text": foreground(colors.selected),
    "--ds-overlay": "#00000080",
  };
  for (const [role, seed] of Object.entries({
    neutral: text,
    info: "#2563eb",
    success: "#15803d",
    warning: "#a16207",
    danger: "#b91c1c",
  })) {
    const mixed = mix(colors.background, seed, 0.1);
    const background = contrast(text, mixed) >= 4.5 ? mixed : colors.background;
    const fg = readableOn(seed, [...surfaces, background]);
    values[`--ds-${role}-bg`] = background;
    values[`--ds-${role}-text`] = fg;
    values[`--ds-${role}-border`] = readable(seed, background, 3);
    values[`--ds-${role}-icon`] = fg;
  }
  values["--forgia-success"] = values["--ds-success-text"]!;
  values["--forgia-warning"] = values["--ds-warning-text"]!;
  values["--forgia-danger"] = values["--ds-danger-text"]!;
  values["--forgia-danger-bg"] = values["--ds-danger-bg"]!;
  values["--forgia-danger-border"] = values["--ds-danger-border"]!;
  return values;
}
export const defaultThemes: Record<"light" | "dark", CustomTheme> = {
  light: {
    sidebar: "#edeff2",
    selected: "#d8dde5",
    accent: "#414b5c",
    background: "#fafafc",
  },
  dark: {
    sidebar: "#18181b",
    selected: "#34343b",
    accent: "#a1a1aa",
    background: "#101012",
  },
};
export function encodeTheme(theme: CustomTheme) {
  const value = customThemeSchema.parse(theme);
  return [value.sidebar, value.selected, value.accent, value.background].join(
    ",",
  );
}
export function decodeTheme(code: string) {
  const parts = code
    .trim()
    .split(",")
    .map((value) => value.trim());
  return customThemeSchema.safeParse(
    parts.length === 4
      ? {
          sidebar: parts[0],
          selected: parts[1],
          accent: parts[2],
          background: parts[3],
        }
      : null,
  );
}
