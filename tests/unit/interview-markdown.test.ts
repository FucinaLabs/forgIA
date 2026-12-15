import assert from "node:assert/strict";
import test from "node:test";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { renderMarkdown } from "../../app/utils/markdown";

test("interview Markdown renders GFM without executing HTML or unsafe links", async () => {
  const markdown =
    '**Importante** `file.ts`\n\n```json\n{"ok":true}\n```\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n<script>alert(1)</script>\n\n[unsafe](javascript:alert(1)) ![image](https://example.com/pixel)';
  const html = await renderToString(
    createSSRApp({ render: () => h("div", renderMarkdown(markdown)) }),
  );
  assert.match(html, /<strong>Importante<\/strong>/);
  assert.match(html, /<pre><code/);
  assert.match(html, /<table>/);
  assert.doesNotMatch(html, /<script|<img|href="javascript:/i);
  assert.match(html, /&lt;script&gt;/);
});
