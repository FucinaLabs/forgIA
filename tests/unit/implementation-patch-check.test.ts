import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  inspectPatch,
  patchCheckAllowsPush,
} from "../../server/domains/implementations/patch-check.ts";
import { implementationWorkspacePath } from "../../server/domains/repositories/git-workspace.ts";

test("required patch checks fail closed on missing receipts, unavailable Git, aborts, timeouts and stale identities", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "forgia-check-"));
  const previous = process.env;
  t.after(async () => {
    process.env = previous;
    await rm(root, { recursive: true, force: true });
  });
  process.env = {
    ...previous,
    DATABASE_URL: "postgres://unused.test/unused",
    BETTER_AUTH_SECRET: "s".repeat(40),
    FORGIA_BOOTSTRAP_TOKEN: "b".repeat(40),
    FORGIA_FILES_DIR: join(root, "files"),
    FORGIA_IMPL_WORKSPACES_DIR: join(root, "workspaces"),
    FORGIA_IMPL_PATCH_CHECK: "required",
  };
  const job = {
    id: randomUUID(),
    organization_id: randomUUID(),
    project_id: randomUUID(),
    owner_id: "fixture",
    lease_token: randomUUID(),
    implementation_id: randomUUID(),
  };
  const stats = {
    reviewTree: "b".repeat(40),
    diffDigest: "d".repeat(64),
    filesChanged: 1,
    insertions: 1,
    deletions: 0,
    files: [],
    truncated: false,
  };
  const repo = {
    repository_id: randomUUID(),
    base_commit: "a".repeat(40),
    workspace_generation: null,
    diff_stats: stats,
  };
  const dir = implementationWorkspacePath(
    job.organization_id,
    job.project_id,
    job.implementation_id,
    repo.repository_id,
  );
  await mkdir(dir, { recursive: true });
  assert.equal(patchCheckAllowsPush(repo), false);
  const unavailable = await inspectPatch(job, repo);
  assert.equal(unavailable.status, "unavailable");
  const controller = new AbortController();
  const running = inspectPatch({ ...job, signal: controller.signal }, repo);
  controller.abort();
  const cancelled = await running;
  assert.equal(cancelled.status, "cancelled");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const timed = inspectPatch(job, repo);
  t.mock.timers.tick(15000);
  const timeout = await timed;
  assert.equal(timeout.status, "timeout");
  for (const patchCheck of [unavailable, cancelled, timeout]) {
    assert.equal(
      patchCheckAllowsPush({ ...repo, diff_stats: { ...stats, patchCheck } }),
      false,
    );
  }
  const passed = { ...unavailable, status: "passed" as const, exitCode: 0 };
  const allowed = (check: typeof passed) =>
    patchCheckAllowsPush({
      ...repo,
      diff_stats: { ...stats, patchCheck: check },
    });
  assert.equal(allowed(passed), true);
  assert.equal(allowed({ ...passed, mode: "off" }), false);
  assert.equal(allowed({ ...passed, exitCode: 2 }), false);
  assert.equal(allowed({ ...passed, repositoryId: randomUUID() }), false);
  assert.equal(allowed({ ...passed, baseCommit: "c".repeat(40) }), false);
  assert.equal(allowed({ ...passed, tree: "e".repeat(40) }), false);
  assert.equal(allowed({ ...passed, diffDigest: "f".repeat(64) }), false);
});
