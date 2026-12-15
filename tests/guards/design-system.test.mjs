import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import {
  inspectDesignSource,
  designSystemIssues,
} from "../../scripts/check-design-system.mjs";
import {
  themePresets,
  themeVariables,
  contrast,
  defaultThemes,
  encodeTheme,
  decodeTheme,
} from "../../shared/appearance/themes.ts";
import {
  densityProfiles,
  densityVariables,
  interfaceDensity,
} from "../../shared/appearance/density.ts";
test("Design System: no feature bypass, contextual AST diagnostics", async () => {
  assert.deepEqual(await designSystemIssues(), []);
  for (const source of [
    '<template><div style="padding:17px" /></template>',
    '<template><div class="p-[17px]" /></template>',
    "<template><UButton :ui=\"{base:'rounded-lg'}\" /></template>",
    "<style scoped>p{color:red}</style><template><p /></template>",
    "<template><table /></template>",
  ])
    assert.ok(
      inspectDesignSource("app/components/example/Form.vue", source).length,
    );
  assert.deepEqual(
    inspectDesignSource(
      "app/components/example/Form.vue",
      '<template><p class="min-w-0 ds-type-body">#ffffff 17px are user content</p></template>',
    ),
    [],
  );
  assert.equal(
    inspectDesignSource(
      "app/components/example/Form.vue",
      "<template><p :class=\"ok ? 'p-[17px]' : 'ds-type-body'\" /></template>",
    )[0].rule,
    "local-visual-value",
  );
  assert.ok(
    inspectDesignSource(
      "app/design-system/bad.ts",
      "import x from '../components/projects/Form.vue'",
    ).length,
  );
});
test("Design System: deterministic palettes and contrast for every surface and state", () => {
  const colors = [
    "#000000",
    "#ffffff",
    "#777777",
    "#ff0000",
    "#00ff00",
    "#0000ff",
  ];
  const inputs = [
    ...themePresets.map((p) => p.colors),
    ...Object.values(defaultThemes),
    ...colors.flatMap((background) =>
      colors.map((accent) => ({
        background,
        accent,
        sidebar: accent,
        selected: background,
      })),
    ),
  ];
  for (const input of inputs) {
    const v = themeVariables(input);
    assert.deepEqual(v, themeVariables(input));
    assert.deepEqual(decodeTheme(encodeTheme(input)).data, input);
    assert.notEqual(v["--forgia-input"], v["--forgia-bg"]);
    for (const [bg, fg, ratio] of [
      ["--forgia-bg", "--forgia-text", 4.5],
      ["--forgia-panel", "--forgia-text", 4.5],
      ["--forgia-input", "--forgia-text", 4.5],
      ["--forgia-raised", "--forgia-muted", 4.5],
      ["--forgia-primary", "--forgia-on-primary", 4.5],
      ["--forgia-primary-hover", "--forgia-on-primary", 4.5],
      ["--forgia-accent-surface", "--forgia-link", 4.5],
      ["--forgia-sidebar", "--forgia-sidebar-text", 4.5],
      ["--forgia-selected", "--forgia-selected-text", 4.5],
      ["--forgia-sidebar", "--forgia-selected", 3],
      ["--forgia-bg", "--forgia-border-strong", 3],
      ["--forgia-bg", "--ds-focus", 3],
    ])
      assert.ok(
        contrast(v[bg], v[fg]) >= ratio,
        `${bg}/${fg}: ${JSON.stringify(input)}`,
      );
    for (const state of ["neutral", "info", "success", "warning", "danger"]) {
      assert.ok(
        contrast(v[`--ds-${state}-bg`], v[`--ds-${state}-text`]) >= 4.5,
      );
      assert.ok(
        contrast(v[`--ds-${state}-bg`], v[`--ds-${state}-border`]) >= 3,
      );
    }
  }
  assert.equal(interfaceDensity("invalid"), "compact");
  for (const key of Object.keys(densityProfiles)) {
    assert.ok(densityProfiles[key].control >= 32);
    assert.ok(densityVariables(key)["--ds-body"]);
  }
});
test("Design System: all internal token references exist and aliases are acyclic", async () => {
  const files = [
    "app/assets/tokens.css",
    "app/assets/design-system/resolved.css",
    "app/assets/design-system/utilities.css",
    "app/assets/design-system/components.css",
  ];
  const css = (await Promise.all(files.map((p) => readFile(p, "utf8")))).join(
    "\n",
  );
  const definitions = new Set(
    [...css.matchAll(/(--(?:ds|forgia)-[\w-]+)\s*:/g)].map((m) => m[1]),
  );
  for (const ref of css.matchAll(/var\((--(?:ds|forgia)-[\w-]+)/g))
    assert.ok(definitions.has(ref[1]), `Missing token ${ref[1]}`);
  const graph = new Map();
  for (const m of css.matchAll(
    /(--(?:ds|forgia)-[\w-]+)\s*:\s*var\((--(?:ds|forgia)-[\w-]+)\)/g,
  ))
    graph.set(m[1], m[2]);
  for (const key of graph.keys()) {
    const seen = new Set();
    let n = key;
    while (graph.has(n)) {
      assert.ok(!seen.has(n), `Token cycle ${n}`);
      seen.add(n);
      n = graph.get(n);
    }
  }
});
