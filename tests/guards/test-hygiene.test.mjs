import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));

const coupledSourcePattern =
  /(?:readFile|readFileSync)\([^)]*(?:app\/|server\/(?:api|domains|lib|middleware)\/|shared\/)/;

async function collectTestFiles(baseDir, dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await collectTestFiles(baseDir, full, out);
    else if (/\.(?:ts|mts|mjs|js)$/.test(entry.name)) {
      out.push(relative(baseDir, full).replace(/\\/g, "/"));
    }
  }
  return out.sort();
}

async function checkStackCoupledTests(targetRoot, listPath) {
  const rawList = await readFile(listPath, "utf8");
  const grandfathered = new Set(
    rawList
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#")),
  );

  const files = [
    ...(await collectTestFiles(targetRoot, join(targetRoot, "tests/unit"))),
    ...(await collectTestFiles(
      targetRoot,
      join(targetRoot, "tests/integration"),
    )),
  ];

  const coupled = new Set();
  for (const rel of files) {
    const content = await readFile(join(targetRoot, rel), "utf8");
    if (coupledSourcePattern.test(content)) coupled.add(rel);
  }

  const unexpected = [...coupled].filter((f) => !grandfathered.has(f));
  assert.deepEqual(
    unexpected,
    [],
    `New stack-coupled tests must test outer boundaries instead of reading source files: ${unexpected.join(", ")}`,
  );

  const resolved = [...grandfathered].filter((f) => !coupled.has(f));
  assert.deepEqual(
    resolved,
    [],
    `Remove fixed entries from tests/fixtures/stack-coupled-tests.txt: ${resolved.join(", ")}`,
  );
}

test("Unit and integration tests do not introduce new coupling to internal source files", async () => {
  await checkStackCoupledTests(
    root,
    join(root, "tests/fixtures/stack-coupled-tests.txt"),
  );
});

test("Stack-coupled tests guard rejects new coupled tests and stale ratchet entries", async (t) => {
  const fixture = await mkdtemp(join(tmpdir(), "forgia-test-hygiene-"));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  await mkdir(join(fixture, "tests/unit"), { recursive: true });
  await mkdir(join(fixture, "tests/integration"), { recursive: true });
  const listPath = join(fixture, "stack-coupled-tests.txt");
  await writeFile(listPath, "");

  await writeFile(
    join(fixture, "tests/unit/coupled.test.mjs"),
    'import { readFile } from "node:fs/promises";\nreadFile(new URL("../../server/lib/auth.ts", import.meta.url));\n',
  );
  await assert.rejects(
    checkStackCoupledTests(fixture, listPath),
    /New stack-coupled tests/,
  );

  await writeFile(listPath, "tests/unit/coupled.test.mjs\n");
  await checkStackCoupledTests(fixture, listPath);

  await writeFile(
    join(fixture, "tests/unit/coupled.test.mjs"),
    'import assert from "node:assert/strict";\nassert.ok(true);\n',
  );
  await assert.rejects(
    checkStackCoupledTests(fixture, listPath),
    /Remove fixed entries/,
  );
});
