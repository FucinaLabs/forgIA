import { stepChannel } from "../../scripts/instrumentation/steps.mjs";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { compileScript, parse } from "vue/compiler-sfc";
import { instrumentTree } from "../../scripts/instrumentation/instrument.mjs";
import { writeReports } from "../../scripts/instrumentation/report.mjs";

test("coverage merges complementary hits and includes unvisited files and Vue scripts", (t) => {
  const stage = mkdtempSync(join(tmpdir(), "forgia-metrics-"));
  t.after(() => rmSync(stage, { recursive: true, force: true }));
  const raw = join(stage, "raw");
  const output = join(stage, "report");
  for (const folder of ["raw", "server", "app", "runtime", "shared"])
    mkdirSync(join(stage, folder));
  const component = join(stage, "app/Card.vue");
  writeFileSync(
    component,
    '<script setup lang="ts">\nconst props = defineProps<{label:string}>();\nconst label = props.label.trim();\n</script><template>{{ label }}</template>',
  );
  const fn = "function choose(x) { return x ? 1 : 0; }";
  const entry = join(stage, "server/choice.ts");
  writeFileSync(entry, fn);
  writeFileSync(join(stage, "runtime/unvisited.ts"), fn);
  writeFileSync(join(stage, "runtime/fixture-provider.ts"), fn);
  const baseline = instrumentTree(stage);
  assert.deepEqual(Object.keys(baseline), [
    "app/Card.vue",
    "runtime/unvisited.ts",
    "server/choice.ts",
  ]);
  const { descriptor } = parse(readFileSync(component, "utf8"));
  assert.ok(compileScript(descriptor, { id: "card" }).bindings.label);
  assert.throws(() => writeReports(baseline, raw, output), /Missing browser/);
  for (const x of [true, false]) {
    const context = { x };
    runInNewContext(readFileSync(entry, "utf8") + "\nchoose(x);", context);
    writeFileSync(
      join(raw, x ? "browser-one.json" : "service.json"),
      JSON.stringify(context.__coverage__),
    );
  }
  const result = writeReports(baseline, raw, output);
  assert.match(result, /frontend/);
  const scopes = JSON.parse(readFileSync(join(output, "scopes.json"), "utf8"));
  for (const metric of ["lines", "functions", "branches"]) {
    assert.equal(scopes.backend[metric].pct, 100);
    assert.equal(scopes.runtime[metric].pct, 0);
  }
  assert.equal(scopes.frontend.lines.total, 1);
  assert.match(
    readFileSync(join(output, "lcov.info"), "utf8"),
    /SF:app\/Card.vue\n[^]*?DA:3,0/,
  );
  const file = "runtime/impl-worker.ts";
  const step = { ...baseline["runtime/unvisited.ts"], path: file };
  const withStep = { ...baseline, [file]: step };
  assert.throws(
    () => writeReports(withStep, raw, output),
    /Missing isolated worker/,
  );
  // Require a sample, even when its counters are all zero.
  writeFileSync(
    join(raw, "impl-worker-test.jsonl"),
    JSON.stringify({ [file]: step }),
  );
  writeReports(withStep, raw, output);
  writeFileSync(join(raw, "bad.json"), JSON.stringify({ "outside.ts": {} }));
  assert.throws(
    () => writeReports(withStep, raw, output),
    /Unexpected coverage file/,
  );
});

test("isolated step exports only fixed-size hit flags for the known baseline", () => {
  const shape = { s: { 0: 0 }, f: { 0: 0 }, b: { 0: [0, 0] } };
  const key = "runtime/impl-worker.ts";
  const { encode, decode } = stepChannel({ [key]: shape });
  const frame = encode({
    [key]: { s: { 0: 12 }, f: { 0: 3 }, b: { 0: [0, 5] } },
    unknown: {},
  });
  assert.deepEqual([...frame], [1, 1, 0, 1]);
  assert.deepEqual(decode(frame), {
    [key]: { s: { 0: 1 }, f: { 0: 1 }, b: { 0: [0, 1] } },
  });
  assert.deepEqual(decode(encode({})), { [key]: shape });
  for (const invalid of [
    frame.subarray(1),
    Buffer.alloc(5),
    Buffer.alloc(4, 2),
  ])
    assert.equal(decode(invalid), undefined);
});
