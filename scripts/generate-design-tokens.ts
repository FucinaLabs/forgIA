import { format } from "prettier";
import { readFile, writeFile } from "node:fs/promises";
import {
  densityProfiles,
  densityVariables,
  type InterfaceDensity,
} from "../shared/appearance/density";
import { defaultThemes, themeVariables } from "../shared/appearance/themes";
const declarations = (values: Record<string, string>) =>
  Object.entries(values)
    .map(([key, value]) => `  ${key}: ${value};`)
    .join("\n");
let css = "/* Generated from shared/appearance. Run npm run ds:generate. */\n";
for (const mode of ["light", "dark"] as const)
  css += `${mode === "light" ? ":root, [data-ds-mode=light]" : ".dark, [data-ds-mode=dark]"} {\n${declarations(themeVariables(defaultThemes[mode]))}\n}\n`;
for (const density of Object.keys(densityProfiles) as InterfaceDensity[])
  css += `${density === "compact" ? ":root, " : ""}:root[data-density=${density}], [data-ds-density=${density}] {\n${declarations(densityVariables(density))}\n}\n`;
css = await format(css, { parser: "css" });
const path = "app/assets/design-system/resolved.css";
if (process.argv.includes("--check")) {
  if ((await readFile(path, "utf8")) !== css)
    throw new Error("Generated design tokens are stale: npm run ds:generate");
} else await writeFile(path, css);
