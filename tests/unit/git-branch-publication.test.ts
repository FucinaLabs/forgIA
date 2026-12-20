import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("publication creates only the authorized ref even if another writer wins after preflight", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "forgia-create-ref-"));
  const previous = process.env;
  t.after(async () => {
    process.env = previous;
    await rm(root, { recursive: true, force: true });
  });
  const files = join(root, "files");
  const workspaces = join(root, "workspaces");
  process.env = {
    ...previous,
    DATABASE_URL: "postgresql://unused.test/unused",
    BETTER_AUTH_SECRET: "x".repeat(32),
    FORGIA_BOOTSTRAP_TOKEN: "x".repeat(32),
    FORGIA_FILES_DIR: files,
    FORGIA_IMPL_WORKSPACES_DIR: workspaces,
  };
  const { implementationWorkspacePath, pushWorkspaceBranch } =
    await import("../../server/domains/repositories/git-workspace.ts");
  const orgId = randomUUID();
  const projectId = randomUUID();
  const implementationId = randomUUID();
  const repositoryId = randomUUID();
  const ids = [orgId, projectId, implementationId, repositoryId] as const;
  const workspaceDir = implementationWorkspacePath(...ids);
  const gitDir = join(files, "impl-git", ...ids);
  const remote = join(root, "remote.git");
  await mkdir(workspaceDir, { recursive: true });
  await mkdir(gitDir, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      env: previous,
      encoding: "utf8",
    }).trim();
  const local = (...args: string[]) =>
    git("--git-dir", gitDir, "--work-tree", workspaceDir, ...args);
  const remoteGit = (...args: string[]) => git("--git-dir", remote, ...args);
  local("init", "-q", "-b", "main");
  local("config", "user.name", "Fixture");
  local("config", "user.email", "fixture@example.test");
  local("commit", "-q", "--allow-empty", "-m", "base");
  git("clone", "-q", "--bare", gitDir, remote);
  const base = remoteGit("rev-parse", "main");
  local("commit", "-q", "--allow-empty", "-m", "candidate");
  const commitSha = local("rev-parse", "HEAD");
  const push = (branchName: string) =>
    pushWorkspaceBranch({
      authorize: async () => branchName !== "revoked",
      implementationId,
      repositoryId,
      workspaceDir,
      url: remote,
      username: "",
      token: "",
      branchName,
      commitSha,
    });
  // Only this test process enables local transport. Run real Git for discovery,
  // receive-pack and push, inserting a competing writer after discovery.
  await writeFile(
    join(root, "git"),
    `#!/bin/sh
set -eu
PATH="\${PATH#*:}"
remote="$(dirname "$0")/remote.git"
for arg in "$@"; do
  case "$arg" in
    *:refs/heads/raced) git --git-dir="$remote" update-ref refs/heads/raced refs/heads/main "" ;;
    *:refs/heads/equal) git --git-dir="$remote" update-ref refs/heads/equal refs/heads/created "" ;;
    *:refs/heads/lost)
      git -c protocol.file.allow=always "$@" >/dev/null
      echo "response lost after 401 bytes" >&2
      exit 1 ;;
  esac
done
exec git -c protocol.file.allow=always "$@"
`,
    { mode: 0o700 },
  );
  process.env.PATH = `${root}:${previous.PATH}`;
  assert.deepEqual(await push("created"), { outcome: "pushed" });
  assert.equal(remoteGit("rev-parse", "created"), commitSha);
  assert.deepEqual(await push("revoked"), {
    outcome: "refused",
    errorCode: "git-push-failed",
  });
  assert.deepEqual(await push("lost"), {
    outcome: "uncertain",
    errorCode: "git-push-uncertain",
  });
  assert.equal(remoteGit("rev-parse", "lost"), commitSha);
  for (const [branch, expected] of [
    ["main", base],
    ["raced", base],
    ["equal", commitSha],
  ] as const) {
    await t.test(branch, async () => {
      const result = await push(branch);
      assert.equal(remoteGit("rev-parse", branch), expected);
      assert.deepEqual(result, {
        outcome: "refused",
        errorCode: "git-branch-exists",
      });
    });
  }
  assert.equal(
    remoteGit("for-each-ref", "--format=%(refname)"),
    ["created", "equal", "lost", "main", "raced"]
      .map((name) => "refs/heads/" + name)
      .join("\n"),
  );
});
