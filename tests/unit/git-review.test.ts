import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmod,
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

test("the approved tree covers every path and cannot be replaced at commit time", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "forgia-review-"));
  const previous = process.env;
  t.after(async () => {
    process.env = previous;
    await rm(root, { recursive: true, force: true });
  });
  const files = join(root, "files");
  process.env = {
    ...previous,
    FORGIA_FILES_DIR: files,
    FORGIA_IMPL_WORKSPACES_DIR: join(root, "workspaces"),
    DATABASE_URL: "postgresql://unused.test/unused",
    BETTER_AUTH_SECRET: "s".repeat(40),
    FORGIA_BOOTSTRAP_TOKEN: "b".repeat(40),
  };
  const {
    implementationWorkspacePath,
    readWorkspaceDiff,
    commitWorkspaceChanges,
  } = await import("../../server/domains/repositories/git-workspace.ts");
  const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()] as const;
  const dir = implementationWorkspacePath(...ids);
  const gitDir = join(files, "impl-git", ...ids);
  await mkdir(dir, { recursive: true });
  await mkdir(gitDir, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", ["--git-dir", gitDir, "--work-tree", dir, ...args], {
      cwd: dir,
      encoding: "utf8",
    }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.test");
  await writeFile(join(dir, "remove.txt"), "remove\n");
  await writeFile(join(dir, "rename.txt"), "move\n");
  await writeFile(join(dir, "run.sh"), "echo ok\n", { mode: 0o644 });
  await writeFile(join(dir, "private.env"), "initial\n");
  const links = ["link, è", "nested/link\nwith-tab\t", ":(glob)*"];
  await mkdir(join(dir, "nested"));
  for (const path of links) await symlink("fixture-target", join(dir, path));
  git("add", "-A");
  git("commit", "-qm", "init");
  const { buildHardenedGitEnv } =
    await import("../../server/domains/repositories/git.ts");
  // Exercise the same hardened Git configuration as implementation checkouts.
  const checkout = () =>
    execFileSync(
      "git",
      ["--git-dir", gitDir, "--work-tree", dir, "checkout-index", "-af"],
      { cwd: dir, env: buildHardenedGitEnv({}) },
    );
  for (const path of links) await rm(join(dir, path));
  checkout();
  for (const path of links) assert.ok((await lstat(join(dir, path))).isFile());
  const baseCommit = git("rev-parse", "HEAD");
  const read = () => readWorkspaceDiff(dir, baseCommit, ["private.env"]);
  const commit = (snapshot: Awaited<ReturnType<typeof read>>) =>
    commitWorkspaceChanges(dir, "forgia/test", "candidate", {
      baseCommit,
      ...snapshot,
    });
  const empty = await read();
  assert.equal(empty.stats.filesChanged, 0);
  assert.deepEqual(await commit(empty), {
    committed: false,
    commitSha: baseCommit,
  });
  const collision = join(dir, links[0]!);
  await writeFile(collision, "replacement");
  await assert.rejects(read(), /review-unsupported-mode/);
  await rm(collision);
  await assert.rejects(read(), /review-unsupported-mode/);
  await mkdir(collision);
  await writeFile(join(collision, "nested"), "replacement");
  await assert.rejects(read(), /review-unsupported-mode/);
  await rm(collision, { recursive: true });
  checkout();
  const parent = join(dir, "nested");
  await rm(parent, { recursive: true });
  await writeFile(parent, "parent replacement");
  await assert.rejects(read(), /review-unsupported-mode/);
  await rm(parent);
  checkout();
  await rm(join(dir, "remove.txt"));
  await rename(join(dir, "rename.txt"), join(dir, "spazi è.txt"));
  await chmod(join(dir, "run.sh"), 0o755);
  for (let i = 0; i < 501; i++)
    await writeFile(
      join(dir, `new-${String(i).padStart(3, "0")}.txt`),
      `line ${i}\n`,
    );
  const reviewed = await read();
  assert.match(reviewed.diffText, /\+line 500\n/);
  assert.match(reviewed.diffText, /new mode 100755/);
  assert.match(reviewed.diffText, /spazi è.txt/);
  assert.ok(reviewed.stats.filesChanged >= 504);
  assert.equal(reviewed.stats.truncated, false);
  assert.equal(git("diff", "--cached", "--name-only"), "");
  await writeFile(join(dir, "new-500.txt"), "different\n");
  await assert.rejects(commit(reviewed), /review/);
  await writeFile(join(dir, "new-500.txt"), "line 500\n");
  await assert.rejects(commit({ ...reviewed, diffText: "" }), /review/);
  await writeFile(join(dir, "binary.bin"), Buffer.from([1, 0, 2]));
  const binary = await read();
  await assert.rejects(commit(binary), /review/);
  await rm(join(dir, "binary.bin"));
  await writeFile(join(dir, "large.txt"), "X".repeat(2 * 1024 * 1024 + 1));
  const large = await read();
  assert.equal(large.stats.truncated, true);
  await assert.rejects(commit(large), /review/);
  await rm(join(dir, "large.txt"));
  await writeFile(join(dir, "private.env"), "DO-NOT-SEND\n");
  await assert.rejects(read(), /excluded/);
  await writeFile(join(dir, "private.env"), "initial\n");
  const { commitSha } = await commit(reviewed);
  assert.equal(
    git("rev-parse", commitSha + "^{tree}"),
    reviewed.stats.reviewTree,
  );
  assert.equal(git("rev-parse", commitSha + "^"), baseCommit);
  assert.equal(git("show", commitSha + ":new-500.txt"), "line 500");
  assert.equal(git("show", commitSha + ":private.env"), "initial");
  assert.equal(git("ls-tree", commitSha, "remove.txt"), "");
  assert.equal(git("show", commitSha + ":spazi è.txt"), "move");
  for (const path of links) {
    assert.match(
      git("--literal-pathspecs", "ls-tree", commitSha, "--", path),
      /^120000 blob /,
    );
    assert.equal(
      git("rev-parse", commitSha + ":" + path),
      git("rev-parse", baseCommit + ":" + path),
    );
    assert.ok((await lstat(join(dir, path))).isFile());
  }
});
