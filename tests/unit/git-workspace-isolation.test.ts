import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const PROJECT_ID = "22222222-2222-4222-8222-222222222222";
const IMPL_ID = "33333333-3333-4333-8333-333333333333";
const REPO_ID = "44444444-4444-4444-8444-444444444444";

test("regression (Sol #2 & Bug #13): protected separate git-dir ignores fake .git inside worktree and handles spaces", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "forgia-git-iso-"));
  const workspacesDir = join(root, "workspaces");
  const filesDir = join(root, "files");
  process.env.DATABASE_URL ||= "postgres://forgia:test@127.0.0.1:5432/forgia";
  process.env.BETTER_AUTH_SECRET ||= "s".repeat(40);
  process.env.FORGIA_BOOTSTRAP_TOKEN ||= "b".repeat(40);
  process.env.FORGIA_FILES_DIR = filesDir;
  process.env.FORGIA_IMPL_WORKSPACES_DIR = workspacesDir;

  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const {
    commitWorkspaceChanges,
    implementationWorkspacePath,
    readWorkspaceDiff,
    removeImplementationWorkspace,
    workspaceExists,
  } = await import("../../server/domains/repositories/git-workspace.ts");

  const workDir = implementationWorkspacePath(
    ORG_ID,
    PROJECT_ID,
    IMPL_ID,
    REPO_ID,
  );
  const gitDir = join(
    filesDir,
    "impl-git",
    ORG_ID,
    PROJECT_ID,
    IMPL_ID,
    REPO_ID,
  );
  await mkdir(workDir, { recursive: true });
  await mkdir(gitDir, { recursive: true, mode: 0o700 });

  const init = spawnSync(
    "git",
    ["--git-dir", gitDir, "--work-tree", workDir, "init", "-b", "main"],
    { encoding: "utf8" },
  );
  assert.equal(init.status, 0, init.stderr);
  await writeFile(join(workDir, "base.txt"), "hello\n", "utf8");
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.invalid",
  };
  assert.equal(
    spawnSync(
      "git",
      ["--git-dir", gitDir, "--work-tree", workDir, "add", "base.txt"],
      { env },
    ).status,
    0,
  );
  assert.equal(
    spawnSync(
      "git",
      ["--git-dir", gitDir, "--work-tree", workDir, "commit", "-m", "init"],
      { env },
    ).status,
    0,
  );
  const baseCommit = spawnSync(
    "git",
    ["--git-dir", gitDir, "--work-tree", workDir, "rev-parse", "HEAD"],
    { encoding: "utf8" },
  ).stdout.trim();

  // Simulate attacker creating a fake .git directory and malicious hook inside the worktree.
  await mkdir(join(workDir, ".git", "hooks"), { recursive: true });
  const markerFile = join(root, "hook-executed");
  await writeFile(
    join(workDir, ".git", "hooks", "pre-commit"),
    `#!/bin/sh\necho pwn > ${markerFile}\nexit 1\n`,
    { mode: 0o755 },
  );

  // Add a real file with spaces in its name (regression Bug #13) and a symlink (must be stripped before commit).
  await writeFile(join(workDir, "new file name.txt"), "change\n", "utf8");
  const symlinkPath = join(workDir, "escape-link");
  await symlink("/etc/passwd", symlinkPath);

  assert.equal(await workspaceExists(workDir), true);

  const diff = await readWorkspaceDiff(workDir, baseCommit);
  assert.match(diff.diffText, /new file name\.txt/);
  assert.ok(diff.stats.filesChanged >= 1);

  const committed = await commitWorkspaceChanges(
    workDir,
    "forgia/test-branch",
    "commit changes",
    { baseCommit, ...diff },
  );
  await assert.rejects(
    () => lstat(symlinkPath),
    "symlinks inside worktree must be removed before commit",
  );
  const tree = spawnSync(
    "git",
    ["--git-dir", gitDir, "ls-tree", "-r", "--name-only", committed.commitSha],
    { encoding: "utf8" },
  );
  assert.equal(tree.status, 0, tree.stderr);
  assert.doesNotMatch(tree.stdout, /escape-link/);
  assert.match(tree.stdout, /new file name\.txt/);
  assert.equal(committed.committed, true);
  assert.notEqual(committed.commitSha, baseCommit);

  // Confirm the fake .git hook inside the worktree never ran.
  await assert.rejects(access(markerFile));

  // Losing protected metadata must never switch Git to a worker-controlled .git.
  await rename(gitDir, gitDir + ".offline");
  assert.equal(await workspaceExists(workDir), false);
  await assert.rejects(readWorkspaceDiff(workDir, baseCommit));
  await rename(gitDir + ".offline", gitDir);

  // Confirm removeImplementationWorkspace removes both workDir and protected gitDir.
  await removeImplementationWorkspace(ORG_ID, PROJECT_ID, IMPL_ID);
  await assert.rejects(access(workDir));
  await assert.rejects(access(gitDir));
});
