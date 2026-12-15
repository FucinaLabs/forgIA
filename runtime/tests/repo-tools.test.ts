import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createConfinedRepoTools,
  resolveConfinedRepos,
  resolveConfinedTarget,
} from "../repo-tools.ts";

test("Confined repo tools read, list, and prevent path traversal or symlink escapes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "forgia-repo-tools-"));
  const outside = await mkdtemp(join(tmpdir(), "forgia-outside-"));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  await writeFile(join(outside, "secret.txt"), "top-secret");

  const orgId = "00000000-0000-4000-8000-000000000001";
  const repoAId = "00000000-0000-4000-8000-000000000011";
  const repoBId = "00000000-0000-4000-8000-000000000012";
  const repoADir = join(root, orgId, repoAId);
  const repoBDir = join(root, orgId, repoBId);
  await mkdir(join(repoADir, "src"), { recursive: true });
  await mkdir(join(repoBDir, "api"), { recursive: true });
  await writeFile(
    join(repoADir, "src", "app.ts"),
    "export const payment = 'card';\n",
  );
  await writeFile(
    join(repoBDir, "api", "routes.ts"),
    "export const route = '/pay';\n",
  );
  await symlink(join(outside, "secret.txt"), join(repoADir, "escape.txt"));

  const single = await resolveConfinedRepos(root, [
    {
      id: repoAId,
      name: "Frontend",
      commit: "a".repeat(40),
      path: `${orgId}/${repoAId}`,
    },
  ]);
  await assert.rejects(
    resolveConfinedTarget("../../etc/passwd", single[0]!.realRoot),
    /path-not-allowed/,
  );
  await assert.rejects(
    resolveConfinedTarget("/etc/passwd", single[0]!.realRoot),
    /path-not-allowed/,
  );
  await assert.rejects(
    resolveConfinedTarget("escape.txt", single[0]!.realRoot),
    /path-not-allowed/,
  );

  const consulted = new Set<string>();
  const singleTools = createConfinedRepoTools(single, consulted, 10);
  const readSingle = singleTools.find((t) => t.name === "read")!;
  const readResult = await readSingle.execute(
    "call-1",
    { path: "src/app.ts" },
    new AbortController().signal,
    undefined,
    {} as never,
  );
  assert.match(
    JSON.stringify(readResult.content),
    /export const payment = 'card';/,
  );
  assert.equal(consulted.has(repoAId), true);

  const multi = await resolveConfinedRepos(root, [
    {
      id: repoAId,
      name: "Frontend",
      commit: "a".repeat(40),
      path: `${orgId}/${repoAId}`,
    },
    {
      id: repoBId,
      name: "Backend",
      commit: "b".repeat(40),
      path: `${orgId}/${repoBId}`,
    },
  ]);
  const multiConsulted = new Set<string>();
  const multiTools = createConfinedRepoTools(multi, multiConsulted, 10);
  const lsMulti = multiTools.find((t) => t.name === "ls")!;
  const lsRes = await lsMulti.execute(
    "call-2",
    {},
    new AbortController().signal,
    undefined,
    {} as never,
  );
  assert.match(JSON.stringify(lsRes.content), /Frontend\//);
  assert.match(JSON.stringify(lsRes.content), /Backend\//);

  const readMulti = multiTools.find((t) => t.name === "read")!;
  const readB = await readMulti.execute(
    "call-3",
    { path: "Backend/api/routes.ts" },
    new AbortController().signal,
    undefined,
    {} as never,
  );
  assert.match(JSON.stringify(readB.content), /export const route = '\/pay';/);
  assert.equal(multiConsulted.has(repoBId), true);

  const findMulti = multiTools.find((t) => t.name === "find")!;
  const findRes = await findMulti.execute(
    "call-4",
    { pattern: "*.ts" },
    new AbortController().signal,
    undefined,
    {} as never,
  );
  assert.match(JSON.stringify(findRes.content), /Frontend\/src\/app\.ts/);
  assert.match(JSON.stringify(findRes.content), /Backend\/api\/routes\.ts/);
});
