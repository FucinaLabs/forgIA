import assert from "node:assert/strict";
import {
  access,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));

function inspectWorkflowContent(name, content) {
  const issues = [];
  if (!/^permissions:\s*\{\s*\}\s*$/m.test(content)) {
    issues.push(`${name}: missing top-level 'permissions: {}'`);
  }
  for (const match of content.matchAll(/^\s*-?\s*uses:\s*([^\s#]+)/gm)) {
    const target = match[1];
    if (!/@[0-9a-f]{40}$/.test(target)) {
      issues.push(
        `${name}: action must be pinned to a 40-char SHA (${target})`,
      );
    }
  }
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (/uses:\s*actions\/checkout@/.test(lines[i])) {
      const block = lines.slice(i, i + 6).join("\n");
      if (!/persist-credentials:\s*false/.test(block)) {
        issues.push(
          `${name}: actions/checkout must set persist-credentials: false`,
        );
      }
    }
  }
  return issues;
}

async function inspectWorkflowsDir(dir) {
  const files = (await readdir(dir))
    .filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))
    .sort();
  assert.ok(files.length > 0, "Expected workflow files");
  const issues = [];
  for (const file of files) {
    issues.push(
      ...inspectWorkflowContent(file, await readFile(join(dir, file), "utf8")),
    );
  }
  return issues;
}

function inspectReleaseGates(name, content) {
  const required = [
    "npm run check",
    "npm run build",
    "npm run test:integration",
    "npm run test:pool",
  ];
  return required
    .filter((cmd) => !content.includes(cmd))
    .map((cmd) => `${name}: missing release gate '${cmd}'`);
}

test("GitHub workflows pin all actions to SHAs and restrict permissions", async () => {
  assert.deepEqual(
    await inspectWorkflowsDir(join(root, ".github/workflows")),
    [],
  );
  const dependabot = await readFile(
    join(root, ".github/dependabot.yml"),
    "utf8",
  );
  assert.match(dependabot, /default-days:\s*7/);
  assert.match(dependabot, /directory:\s*"\/runtime"/);
});

test("Release workflows, CODEOWNERS, PR template, and git hooks enforce anti-regression gates", async () => {
  for (const wf of ["release.yml", "release-preflight.yml"]) {
    const content = await readFile(join(root, ".github/workflows", wf), "utf8");
    assert.deepEqual(inspectReleaseGates(wf, content), []);
  }
  const codeowners = await readFile(join(root, ".github/CODEOWNERS"), "utf8");
  for (const protectedPath of [
    "/server/database/migrations/",
    "/server/middleware/",
    "/compose.yaml",
    "/Dockerfile",
    "/.github/",
    "/app/components/",
    "/app/design-system/",
  ]) {
    assert.ok(
      codeowners.includes(protectedPath),
      `CODEOWNERS missing ${protectedPath}`,
    );
  }
  const prTemplate = await readFile(
    join(root, ".github/pull_request_template.md"),
    "utf8",
  );
  assert.match(prTemplate, /Regression test/i);
  assert.match(prTemplate, /git diff --stat/);
  assert.match(prTemplate, /append-only/i);

  const prHygiene = await readFile(
    join(root, ".github/workflows/pr-hygiene.yml"),
    "utf8",
  );
  assert.match(prHygiene, /server\\\/database\\\/migrations/);

  for (const hook of [".githooks/pre-commit", ".githooks/pre-push"]) {
    await access(join(root, hook), constants.X_OK);
  }
});

test("Release gate guard rejects release workflows missing required verification stages", () => {
  const issues = inspectReleaseGates(
    "weak-release.yml",
    "run: npm run check\nrun: npm run build\n",
  );
  assert.equal(issues.length, 2);
  assert.ok(issues.some((m) => m.includes("test:integration")));
  assert.ok(issues.some((m) => m.includes("test:pool")));
});

test("Workflow hygiene guard rejects unpinned actions, broad permissions, and credential persistence", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "forgia-wf-guard-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(
    join(dir, "bad.yml"),
    [
      "name: Bad",
      "on: push",
      "permissions: write-all",
      "jobs:",
      "  test:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - uses: actions/checkout@v4",
    ].join("\n"),
  );
  const issues = await inspectWorkflowsDir(dir);
  assert.equal(issues.length, 3);
  assert.ok(issues.some((m) => m.includes("permissions: {}")));
  assert.ok(issues.some((m) => m.includes("40-char SHA")));
  assert.ok(issues.some((m) => m.includes("persist-credentials: false")));
});
