import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  inspectRepository,
  inspectSource,
} from "../../scripts/check-architecture.mjs";

const fixtures = [
  ["node-globals", "shared/example.ts", "const key = process.env.KEY;"],
  ["dynamic-code", "app/example.ts", "new Function('untrusted');"],
  [
    "ssr-module-state",
    "app/composables/example.ts",
    "const person = ref(null);",
  ],
  [
    "shared-boundary",
    "shared/example.ts",
    'export { x } from "../server/lib/database";',
  ],
  ["shared-boundary", "shared/example.ts", 'import type { Ref } from "vue";'],
  [
    "shared-boundary",
    "shared/example.ts",
    'const fs = await import("node:fs");',
  ],
  [
    "browser-boundary",
    "app/example.ts",
    'import { x } from "~~/server/lib/database";',
  ],
  ["browser-boundary", "app/example.ts", 'type Pool = import("pg").Pool;'],
  ["browser-boundary", "app/example.ts", 'const crypto = require("crypto");'],
  [
    "server-boundary",
    "server/domains/example.ts",
    'import { x } from "../../app/utils/example";',
  ],
  [
    "shared-notifications",
    "app/example.ts",
    'useToast().add({ title: "Error" });',
  ],
  ["explicit-any", "server/example.ts", "const value: any = null;"],
  ["type-suppression", "app/example.ts", "// @ts-ignore\nconst x = missing;"],
  ["dynamic-code", "shared/example.ts", 'eval("untrusted");'],
  [
    "ssr-query-singleton",
    "app/plugins/example.ts",
    "export const client = new QueryClient();",
  ],
  [
    "vue-typescript",
    "app/components/Example.vue",
    "<script setup>const x = 1;</script>",
  ],
  [
    "shared-controls",
    "app/components/Example.vue",
    "<template><USelect /></template>",
  ],
  [
    "unsafe-html",
    "app/components/Example.vue",
    '<template><p v-html="value" /></template>',
  ],
  [
    "theme-tokens",
    "app/components/Example.vue",
    '<template><p class="bg-red-500" /></template>',
  ],
  [
    "select-empty-item-value",
    "app/components/Example.vue",
    "<template><AppSelectMenu :items=\"[{ label: 'All', value: '' }]\" /></template>",
  ],
  [
    "select-empty-item-value",
    "app/components/Example.vue",
    '<script setup lang="ts">const opts = computed(() => [{ label: "All", value: "" }]);</script><template><AppSelectMenu :items="opts" /></template>',
  ],
  [
    "select-empty-item-value",
    "app/components/Example.vue",
    "<template><AppSelectMenu :items=\"[{ name: 'All', id: '' }]\" value-key=\"id\" /></template>",
  ],
  [
    "select-empty-item-value",
    "app/components/Example.vue",
    "<template><AppSelectMenu :items=\"['', 'open']\" /></template>",
  ],
];
for (const [rule, file, source] of fixtures)
  test(`${rule} rejects ${source.slice(0, 60)}`, () => {
    assert.ok(inspectSource(file, source).some((issue) => issue.rule === rule));
  });

test("Supported patterns and inert examples are accepted", () => {
  for (const [file, source] of [
    [
      "app/composables/example.ts",
      "export function useExample() { const person = ref(null); }",
    ],
    ["app/example.ts", "const value = { process: 'fixture' };"],
    [
      "shared/example.ts",
      'import { z } from "zod"; import type { X } from "./types";',
    ],
    [
      "app/example.ts",
      'const example = "import x from \\\"node:fs\\\""; // useToast()\nconst text = "@ts-ignore";',
    ],
    [
      "app/plugins/example.ts",
      "export default defineNuxtPlugin(() => { const client = new QueryClient(); });",
    ],
    [
      "app/components/AppSelectMenu.vue",
      '<script setup lang="ts">import { USelectMenu } from "#components";</script><template><USelectMenu /></template>',
    ],
    [
      "app/components/Example.vue",
      '<script setup lang="ts">const value: unknown = null;</script><template><AppSelectMenu :items="[]" /><p>{{ value }}</p></template>',
    ],
    [
      "app/composables/useAppNotification.ts",
      "export function useAppNotification() { return useToast(); }",
    ],
    [
      "app/components/Example.vue",
      '<script setup lang="ts">const opts = computed(() => [{ label: "All", value: "__all__" }]);</script><template><AppSelectMenu :items="opts" /></template>',
    ],
    [
      "app/components/Example.vue",
      '<script setup lang="ts">const form = { value: "" };</script><template><p>{{ form.value }}</p></template>',
    ],
    [
      "app/components/Example.vue",
      "<template><AppSelectMenu :items=\"[{ type: 'separator' }, { label: 'Open', value: 'open' }]\" /></template>",
    ],
  ])
    assert.deepEqual(inspectSource(file, source), [], file);
});

test("All application sources respect the architecture rules", async () => {
  assert.deepEqual(
    await inspectRepository(fileURLToPath(new URL("../../", import.meta.url))),
    [],
  );
});
