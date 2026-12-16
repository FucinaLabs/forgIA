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

test("Every repository tool enforces exclusions for direct, recursive and multi-repository access", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "forgia-exclusions-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repoA = join(root, "a");
  const repoB = join(root, "b");
  for (const repo of [repoA, repoB]) {
    await mkdir(join(repo, "secret"), { recursive: true });
    await mkdir(join(repo, ".github", "workflows"), { recursive: true });
    await writeFile(
      join(repo, ".github", "workflows", "ci.ts"),
      "needle hidden-allowed\n",
    );
    await writeFile(join(repo, "UPPER.TS"), "needle upper-allowed\n");
    await mkdir(join(repo, "🔐"));
    await writeFile(
      join(repo, "🔐", "credentials-unicode.ts"),
      "needle forbidden-unicode\n",
    );
    await writeFile(join(repo, "allowed.ts"), "needle allowed context\n");
    await writeFile(
      join(repo, "secret", "credentials.ts"),
      "needle forbidden-value\n",
    );
    await writeFile(join(repo, ".env"), "needle forbidden-env\n");
    await writeFile(join(repo, "caffè.ts"), "needle unicode\n");
    await symlink(
      join(repo, "secret", "credentials.ts"),
      join(repo, "alias.ts"),
    );
  }
  const repos = await resolveConfinedRepos(root, [
    {
      id: "a",
      name: "A",
      path: "a",
      commit: "a".repeat(40),
      rules: ["secret/", ".env", "🔐/"],
    },
    {
      id: "b",
      name: "B",
      path: "b",
      commit: "b".repeat(40),
      rules: ["secret/", ".env", "🔐/"],
    },
  ]);
  for (const selected of [[repos[0]!], repos]) {
    const tools = createConfinedRepoTools(selected, new Set(), 100);
    const call = (name: string, args: Record<string, unknown>) =>
      tools
        .find((tool) => tool.name === name)!
        .execute(
          "id",
          args,
          new AbortController().signal,
          undefined,
          {} as never,
        );
    const prefix = selected.length === 1 ? "" : "A/";
    for (const path of [
      ".env",
      "secret/credentials.ts",
      "alias.ts",
      "🔐/credentials-unicode.ts",
    ]) {
      await assert.rejects(
        call("read", { path: prefix + path }),
        /path-not-allowed/,
      );
      await assert.rejects(
        call("grep", { path: prefix + path, pattern: "needle" }),
        /path-not-allowed/,
      );
    }
    for (const [name, args] of [
      ["ls", { path: prefix || "." }],
      ["find", { pattern: "*" }],
      ["grep", { pattern: "needle", context: 2 }],
    ] as const) {
      const result = JSON.stringify(await call(name, args));
      assert.doesNotMatch(
        result,
        /forbidden|credentials|\.env|alias\.ts|secret|🔐/,
      );
      assert.match(result, /allowed\.ts/);
    }
    assert.match(
      JSON.stringify(await call("grep", { pattern: "unicode" })),
      /caffè\.ts/,
    );
    assert.match(
      JSON.stringify(await call("find", { pattern: "*.ts" })),
      /UPPER\.TS/,
    );
    assert.match(
      JSON.stringify(await call("find", { pattern: "**/*.ts" })),
      /\.github\/workflows\/ci\.ts/,
    );
    assert.match(
      JSON.stringify(
        await call("grep", {
          path: prefix + ".github",
          glob: "workflows/*.ts",
          pattern: "hidden-allowed",
        }),
      ),
      /hidden-allowed/,
    );
    assert.match(
      JSON.stringify(await call("read", { path: prefix + "allowed.ts" })),
      /needle allowed/,
    );
  }
  const cachedTools = createConfinedRepoTools([repos[0]!], new Set(), 10);
  const execute = (name: string, args: Record<string, unknown>) =>
    cachedTools
      .find((tool) => tool.name === name)!
      .execute(
        "cache",
        args,
        new AbortController().signal,
        undefined,
        {} as never,
      );
  await execute("find", { pattern: "*.ts" });
  await rm(join(repoA, "allowed.ts"));
  await symlink(
    join(repoA, "secret", "credentials.ts"),
    join(repoA, "allowed.ts"),
  );
  await assert.rejects(
    execute("grep", { pattern: "needle" }),
    /path-not-allowed/,
    "Cached listings cannot turn a changed symlink into readable content",
  );
});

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
