import assert from "node:assert/strict";
import {
  customThemeSchema,
  themePresets,
  randomTheme,
  themeVariables,
  contrast,
  foreground,
  encodeTheme,
  decodeTheme,
} from "../../shared/appearance/themes";
export function verifyThemes() {
  for (const preset of themePresets) {
    assert.equal(customThemeSchema.safeParse(preset.colors).success, true);
    assert.deepEqual(
      decodeTheme(encodeTheme(preset.colors)).data,
      preset.colors,
    );
    const vars = themeVariables(preset.colors);
    for (const [surface, fg] of [
      ["--forgia-sidebar", "--forgia-sidebar-text"],
      ["--forgia-selected", "--forgia-selected-text"],
      ["--forgia-primary", "--forgia-on-primary"],
      ["--forgia-bg", "--forgia-text"],
      ["--forgia-panel", "--forgia-text"],
    ] as const)
      assert.ok(
        contrast(vars[surface]!, vars[fg]!) >= 4.5,
        `${preset.id}: ${surface}`,
      );
  }
  for (const mode of ["light", "dark"] as const) {
    for (let i = 0; i < 360; i++) {
      let seed = i + 1;
      const colors = randomTheme(mode, () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 2 ** 32;
      });
      assert.equal(customThemeSchema.safeParse(colors).success, true);
      assert.ok(contrast(colors.background, colors.accent) >= 4.5);
      assert.ok(contrast(colors.sidebar, colors.selected) >= 1.3);
      assert.ok(
        contrast(colors.background, foreground(colors.background)) >= 4.5,
      );
      assert.ok(contrast(colors.selected, foreground(colors.selected)) >= 4.5);
    }
  }
  for (let shade = 0; shade < 256; shade++) {
    const color = "#" + shade.toString(16).padStart(2, "0").repeat(3);
    assert.ok(contrast(color, foreground(color)) >= 4.5);
  }
  for (const code of [
    "#fff,#000,#aaa,#bbb",
    "#000000,#ffffff,#112233",
    "#000000,#ffffff,#112233,#445566,extra",
    "red,blue,green,black",
    "url(https://example.test),#000000,#ffffff,#111111",
  ])
    assert.equal(decodeTheme(code).success, false);
  assert.equal(
    customThemeSchema.safeParse({
      sidebar: "#000000",
      selected: "#000000",
      accent: "#ffffff",
      background: "#ffffff",
      css: "display:none",
    }).success,
    false,
  );
}
