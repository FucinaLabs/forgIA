import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import {
  jiraToMarkdown,
  markdownToJira,
} from "../../server/domains/ticketing/jira-adf";
import { renderMarkdown } from "../../app/utils/markdown";
import { defaultThemes, themeVariables } from "../../shared/appearance/themes";

const root = fileURLToPath(new URL("../../", import.meta.url));
const snapshotPath = join(root, "tests/fixtures/golden/transformations.json");

async function buildGoldenOutput() {
  const sampleMarkdown = [
    "# Titolo documento",
    "",
    "**Grassetto** e *corsivo* con `codiceInline()`.",
    "",
    "- Primo elemento",
    "- Secondo elemento",
    "",
    "```ts",
    "const total = 42;",
    "```",
    "",
    "| Campo | Valore |",
    "| - | - |",
    "| Stato | Pronto |",
    "",
    '<script>alert("xss")</script>',
  ].join("\n");

  const adf = markdownToJira(sampleMarkdown);
  const adfRoundTrip = jiraToMarkdown(adf);
  const renderedHtml = await renderToString(
    createSSRApp({ render: () => h("div", renderMarkdown(sampleMarkdown)) }),
  );

  return {
    jiraAdf: adf,
    jiraMarkdownRoundTrip: adfRoundTrip,
    interviewMarkdownHtml: renderedHtml,
    defaultThemeTokens: {
      light: themeVariables(defaultThemes.light),
      dark: themeVariables(defaultThemes.dark),
    },
  };
}

test("Deterministic transformations match golden snapshots", async () => {
  const actual = await buildGoldenOutput();
  if (process.env.UPDATE_GOLDEN_SNAPSHOTS === "1") {
    await mkdir(dirname(snapshotPath), { recursive: true });
    await writeFile(snapshotPath, JSON.stringify(actual, null, 2) + "\n");
  }
  const expected = JSON.parse(await readFile(snapshotPath, "utf8"));
  assert.deepEqual(actual, expected);
});
