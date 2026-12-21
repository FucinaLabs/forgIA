import assert from "node:assert/strict";
import { test } from "node:test";
import {
  mkdtemp,
  mkdir,
  writeFile,
  utimes,
  access,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAiExclusionMatcher } from "../../shared/ai-exclusions";
import {
  parseAiExclusionText,
  aiExclusionUpdateSchema,
  DEFAULT_AI_EXCLUSIONS,
} from "../../shared/schemas/ai-exclusions";
import { sweepProjectCheckouts } from "../../server/domains/repositories/cleanup";

test("Exclusions use additive rooted, basename, directory and recursive rules", () => {
  const excluded = createAiExclusionMatcher([
    ...DEFAULT_AI_EXCLUSIONS,
    "/private/",
    "secrets/",
    "src/**/internal?.ts",
    "/config.json",
  ]);
  for (const [path, dir] of [
    [".env", false],
    ["nested/.env.production", false],
    ["nested/key.pem", false],
    ["secrets", true],
    ["secrets/password.txt", false],
    ["nested/secrets/password.txt", false],
    ["private/file.txt", false],
    ["src/internal1.ts", false],
    ["src/a/b/internal2.ts", false],
    ["config.json", false],
  ] as const)
    assert.equal(excluded(path, dir), true, path);
  for (const path of [
    "public/readme.md",
    "nested/private/file.txt",
    "secrets",
    "src/internal22.ts",
    "nested/config.json",
    "public/env.ts",
  ])
    assert.equal(excluded(path), false, path);
  assert.deepEqual(
    parseAiExclusionText("# comment\r\n /private/ \r\n*.key\n"),
    ["/private/", "*.key"],
  );
  const unicode = createAiExclusionMatcher(["🔐/", "/clé?.txt"]);
  assert.equal(unicode("nested/🔐/credentials.json"), true);
  assert.equal(unicode("clé😀.txt"), true);
  assert.equal(unicode("cléab.txt"), false);
  for (const rule of [
    "!secret",
    "../secret",
    "a/../secret",
    "a\\secret",
    "[abc]",
    "a\0b",
  ])
    assert.equal(
      aiExclusionUpdateSchema.safeParse({ revision: 0, rules: [rule] }).success,
      false,
      rule,
    );
});

test("Checkout sweep preserves live, recent, symlinked and recoverable resources", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forgia-sweep-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const live = "00000000-0000-4000-8000-000000000001";
  const orphan = "00000000-0000-4000-8000-000000000002";
  const recent = "00000000-0000-4000-8000-000000000003";
  const missing = "00000000-0000-4000-8000-000000000004";
  const backup = ".backup-00000000-0000-4000-8000-000000000005";
  const stage = ".staging-00000000-0000-4000-8000-000000000006";
  const realStage = await mkdtemp(join(directory, ".staging-"));
  const old = new Date(Date.now() - 3 * 86400000);
  await utimes(realStage, old, old);
  const recentStage = await mkdtemp(join(directory, ".staging-"));
  for (const id of [live, orphan, recent, backup, stage]) {
    await mkdir(join(directory, id));
    await writeFile(join(directory, id, "source.ts"), "source");
    if (id !== recent) await utimes(join(directory, id), old, old);
  }
  await symlink(join(directory, live), join(directory, missing));
  assert.equal(
    await sweepProjectCheckouts(
      directory,
      new Set([live, "00000000-0000-4000-8000-000000000007"]),
      100,
    ),
    3,
  );
  await assert.rejects(access(realStage), { code: "ENOENT" });
  await access(recentStage);
  await access(join(directory, live, "source.ts"));
  await access(join(directory, recent, "source.ts"));
  await access(join(directory, backup, "source.ts"));
  await assert.rejects(access(join(directory, orphan)));
  await assert.rejects(access(join(directory, stage)));
  assert.equal(await sweepProjectCheckouts(directory, new Set([live]), 100), 1);
  await access(join(directory, live, "source.ts"));
});

test(
  "captureExclusionPolicy rejects a FIFO .forgiaignore without blocking",
  { timeout: 5000 },
  async (t) => {
    const { spawnSync } = await import("node:child_process");
    const root = await mkdtemp(join(tmpdir(), "forgia-fifo-ignore-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    process.env.DATABASE_URL = "postgresql://forgia:test@127.0.0.1:5432/forgia";
    process.env.BETTER_AUTH_SECRET = "s".repeat(40);
    process.env.FORGIA_BOOTSTRAP_TOKEN = "b".repeat(40);
    process.env.FORGIA_REPOS_DIR = root;

    const { repositoryCheckoutPath } =
      await import("../../server/domains/repositories/git");
    const { captureExclusionPolicy } =
      await import("../../server/domains/repositories/exclusions");

    const orgId = "00000000-0000-4000-8000-000000000001";
    const projectId = "00000000-0000-4000-8000-000000000002";
    const repoId = "00000000-0000-4000-8000-000000000003";
    const checkout = repositoryCheckoutPath(orgId, projectId, repoId);
    await mkdir(checkout, { recursive: true });
    const mkfifo = spawnSync("mkfifo", [join(checkout, ".forgiaignore")]);
    assert.equal(mkfifo.status, 0, mkfifo.stderr?.toString());

    const fakeDb = {
      query: async (sql: string) => {
        if (sql.includes("FROM forgia_repository"))
          return { rows: [{ id: repoId, rules: [] }] };
        if (sql.includes("FROM forgia_ai_exclusions"))
          return { rows: [{ rules: [], revision: 0 }] };
        if (sql.includes("forgia.organization_id"))
          return { rows: [{ id: orgId }] };
        throw new Error(`Unexpected SQL: ${sql}`);
      },
    } as unknown as import("pg").PoolClient;

    await assert.rejects(
      () => captureExclusionPolicy(fakeDb, projectId),
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        "statusCode" in error &&
        (error as { statusCode: number }).statusCode === 422,
    );
  },
);
