import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { implementationWorkspacePath } from "../../server/domains/repositories/git-workspace.ts";
import {
  stageStep,
  copyStepResult,
} from "../../server/domains/implementations/step-workspace.ts";
import type { StoredImplementationRepoRow } from "../../server/domains/implementations/store.ts";

test("workspace imports enforce a shared byte budget and clean up only their own versions", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "forgia-step-budget-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const steps = join(root, "steps");
  Object.assign(process.env, {
    DATABASE_URL: "postgres://fixture:fixture@127.0.0.1:1/forgia_queue_test",
    BETTER_AUTH_SECRET: "s".repeat(40),
    FORGIA_BOOTSTRAP_TOKEN: "b".repeat(40),
    FORGIA_IMPL_WORKSPACES_DIR: join(root, "workspaces"),
    FORGIA_IMPL_STEPS_DIR: steps,
    FORGIA_IMPL_MAX_COPY_MB: "2",
  });
  const job = {
    id: randomUUID(),
    owner_id: "fixture",
    organization_id: randomUUID(),
    project_id: randomUUID(),
    implementation_id: randomUUID(),
    lease_token: randomUUID(),
  };
  const path = (id: string, version?: string) =>
    implementationWorkspacePath(
      job.organization_id,
      job.project_id,
      job.implementation_id,
      id,
      version,
    );
  const ids = [randomUUID(), randomUUID()];
  const rows: StoredImplementationRepoRow[] = ids.map((id) => ({
    id: randomUUID(),
    repository_id: id,
    implementation_id: job.implementation_id,
    repository_name: "repo",
    repository_revision: 0,
    base_branch: "main",
    base_commit: "a".repeat(40),
    head_commit: null,
    push_state: "pending",
    pushed_branch: null,
    pushed_commit: null,
    pushed_at: null,
    diff_stats: null,
    has_diff_artifact: false,
    workspace_generation: null,
    diff_artifact_id: null,
    last_error_code: null,
  }));
  const payload = Buffer.concat([
    Buffer.alloc(512 * 1024, 1),
    Buffer.alloc(512 * 1024, 2),
  ]);
  for (const id of ids) {
    await mkdir(path(id), { recursive: true });
    await writeFile(join(path(id), "file"), payload);
  }
  const signal = new AbortController().signal;
  async function prepare() {
    const step = randomUUID();
    const repos = ids.map((id) => ({
      id,
      name: "repo",
      baseBranch: "main",
      baseCommit: "a".repeat(40),
      rules: [],
      path: join(job.organization_id, job.project_id, step, id),
    }));
    await stageStep(job, step, rows, repos, signal);
    return { step, repos };
  }
  for (const excess of [0, 1]) {
    const { step, repos } = await prepare();
    if (excess)
      await truncate(
        join(steps, repos[1]!.path, "file"),
        payload.length + excess,
      );
    const importing = copyStepResult(job, step, rows, repos, signal);
    if (excess) await assert.rejects(importing, { code: "workspace-bytes" });
    else await importing;
    for (const id of ids) {
      if (excess)
        await assert.rejects(access(path(id, step)), { code: "ENOENT" });
      else
        assert.deepEqual(await readFile(join(path(id, step), "file")), payload);
      assert.deepEqual(await readFile(join(path(id), "file")), payload);
    }
  }

  await t.test(
    "replaying an import leaves the existing generation intact",
    async () => {
      const { step, repos } = await prepare();
      await assert.rejects(stageStep(job, step, rows, repos, signal), {
        code: "EEXIST",
      });
      await copyStepResult(job, step, rows, repos, signal);
      await assert.rejects(copyStepResult(job, step, rows, repos, signal), {
        code: "EEXIST",
      });
      for (const id of ids)
        assert.deepEqual(await readFile(join(path(id, step), "file")), payload);
    },
  );

  await t.test("concurrent imports leave one complete generation", async () => {
    const { step, repos } = await prepare();
    const results = await Promise.allSettled([
      copyStepResult(job, step, rows, repos, signal),
      copyStepResult(job, step, rows, repos, signal),
    ]);
    assert.equal(
      results.filter((result) => result.status === "fulfilled").length,
      1,
    );
    const failed = results.find((result) => result.status === "rejected");
    assert.equal(failed?.reason.code, "EEXIST");
    for (const id of ids)
      assert.deepEqual(await readFile(join(path(id, step), "file")), payload);
  });

  await t.test(
    "a collision in the second repository rolls back only the first",
    async () => {
      const { step, repos } = await prepare();
      const occupied = path(ids[1]!, step);
      await mkdir(occupied, { recursive: true });
      await writeFile(join(occupied, "prior"), "accepted");
      await assert.rejects(copyStepResult(job, step, rows, repos, signal), {
        code: "EEXIST",
      });
      await assert.rejects(access(path(ids[0]!, step)), { code: "ENOENT" });
      assert.equal(await readFile(join(occupied, "prior"), "utf8"), "accepted");
    },
  );

  await t.test(
    "capacity failures are distinct from other filesystem errors",
    async (t) => {
      const { step, repos } = await prepare();
      const original = fs.mkdir;
      let failure = "ENOSPC";
      const mock = t.mock.method(
        fs,
        "mkdir",
        async (
          dir: Parameters<typeof mkdir>[0],
          options?: Parameters<typeof mkdir>[1],
        ) => {
          if (
            dir === path(ids[1]!, step) ||
            dir === join(steps, job.organization_id, job.project_id)
          )
            throw Object.assign(new Error("synthetic filesystem error"), {
              code: failure,
            });
          return original(dir, options);
        },
      );
      // The production code imports named bindings from node:fs/promises.
      syncBuiltinESMExports();
      try {
        for (const code of ["ENOSPC", "EDQUOT", "EACCES"]) {
          failure = code;
          const expected = {
            code: code === "EACCES" ? code : "workspace-full",
          };
          await assert.rejects(
            stageStep(job, randomUUID(), rows, repos, signal),
            expected,
          );
          await assert.rejects(
            copyStepResult(job, step, rows, repos, signal),
            expected,
          );
          for (const id of ids) {
            await assert.rejects(access(path(id, step)), { code: "ENOENT" });
            assert.deepEqual(await readFile(join(path(id), "file")), payload);
          }
        }
      } finally {
        mock.mock.restore();
        syncBuiltinESMExports();
      }
    },
  );
});
