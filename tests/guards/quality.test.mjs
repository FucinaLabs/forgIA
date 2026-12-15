import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = fileURLToPath(new URL("../../", import.meta.url));
const knip = join(root, "node_modules/knip/bin/knip.js");

test("L’analisi distingue gli auto-import Nuxt dal codice inutilizzato", async (t) => {
  const fixture = await mkdtemp(join(tmpdir(), "forgia-quality-"));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  async function put(path, content) {
    const target = join(fixture, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  const dependencies = JSON.parse(
    await readFile(join(root, "package.json"), "utf8"),
  ).dependencies;
  const manifest = {
    name: "forgia-quality-fixture",
    private: true,
    type: "module",
    scripts: { build: "nuxt build" },
    dependencies: { nuxt: dependencies.nuxt, vue: dependencies.vue },
  };
  const config = JSON.parse(await readFile(join(root, "knip.json"), "utf8"));
  // The fixture has no icon bundle, TypeScript runner or OpenSSL commands.
  config.ignoreDependencies = [];
  config.ignoreBinaries = [];
  await symlink(
    join(root, "node_modules"),
    join(fixture, "node_modules"),
    "dir",
  );
  await put("package.json", JSON.stringify(manifest));
  await put("knip.json", JSON.stringify(config));
  await put("nuxt.config.ts", "export default {};");
  await put("app/app.vue", "<template><UsedCard /></template>");
  await put(
    "app/components/UsedCard.vue",
    '<script setup lang="ts">import { ref } from "vue"; const suffix = ref("!");</script><template>{{ useExample() }}{{ suffix }}</template>',
  );
  await put(
    "app/composables/useExample.ts",
    'import { label } from "../../shared/example"; export function useExample() { return label; }',
  );
  await put("shared/example.ts", 'export const label = "Fixture";');
  await put(
    "server/domains/example.ts",
    "export function ping() { return true; }",
  );
  await put(
    "server/api/ping.get.ts",
    'import { ping } from "../domains/example"; export default defineEventHandler(() => ping());',
  );
  // Match Nuxt's generated declarations: registration alone is not usage.
  await put(
    ".nuxt/imports.d.ts",
    'export { useExample } from "../app/composables/useExample";',
  );
  await put(
    ".nuxt/components.d.ts",
    'export const UsedCard: typeof import("../app/components/UsedCard.vue")["default"];',
  );
  function analyze(args = []) {
    const env = { ...process.env, CI: "1" };
    // Knip must emit its JSON report, not the parent test runner's IPC protocol.
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(
      process.execPath,
      [knip, "--reporter", "json", ...args],
      {
        cwd: fixture,
        encoding: "utf8",
        timeout: 30000,
        env,
      },
    );
    assert.ifError(result.error);
    assert.ok(result.stdout, result.stderr);
    return { status: result.status, ...JSON.parse(result.stdout) };
  }
  await t.test(
    "componenti, composable e route impliciti restano raggiungibili",
    () => {
      const result = analyze();
      assert.equal(result.status, 0, JSON.stringify(result.issues));
      assert.deepEqual(result.issues, []);
    },
  );
  await t.test(
    "file, export e dipendenze inutilizzati fanno fallire il controllo",
    async () => {
      await put(
        "app/components/OrphanCard.vue",
        "<template><p>Unused</p></template>",
      );
      await put(
        "app/composables/useOrphan.ts",
        'export function useOrphan() { return "Unused"; }',
      );
      await put(
        ".nuxt/imports.d.ts",
        'export { useExample } from "../app/composables/useExample"; export { useOrphan } from "../app/composables/useOrphan";',
      );
      await put(
        ".nuxt/components.d.ts",
        'export const UsedCard: typeof import("../app/components/UsedCard.vue")["default"]; export const OrphanCard: typeof import("../app/components/OrphanCard.vue")["default"];',
      );
      await put(
        "shared/example.ts",
        'export const label = "Fixture"; export const unusedExport = "Unused";',
      );
      manifest.dependencies.qrcode = dependencies.qrcode;
      await put("package.json", JSON.stringify(manifest));
      const result = analyze();
      assert.equal(result.status, 1);
      const issue = (path) =>
        result.issues.find((entry) => entry.file === path);
      assert.ok(issue("app/components/OrphanCard.vue")?.files.length);
      assert.ok(issue("app/composables/useOrphan.ts")?.files.length);
      assert.ok(
        issue("shared/example.ts")?.exports.some(
          (entry) => entry.name === "unusedExport",
        ),
      );
      assert.ok(
        issue("package.json")?.dependencies.some(
          (entry) => entry.name === "qrcode",
        ),
      );
    },
  );
  await t.test(
    "le dipendenze circolari fanno fallire il controllo",
    async () => {
      await put(
        "server/domains/example.ts",
        'import { pong } from "./loop"; export function ping() { return pong(); }',
      );
      await put(
        "server/domains/loop.ts",
        'import { ping } from "./example"; export function pong() { return ping(); }',
      );
      const result = analyze(["--cycles"]);
      assert.equal(result.status, 1);
      assert.ok(result.issues.some((issue) => issue.cycles.length));
    },
  );
});
