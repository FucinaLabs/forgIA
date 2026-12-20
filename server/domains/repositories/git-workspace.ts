import { AI_EXCLUSION_FILE } from "../../../shared/schemas/ai-exclusions";
import { spawn } from "node:child_process";
import { isUtf8 } from "node:buffer";
import {
  access,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  rm,
} from "node:fs/promises";
import { diffDigest, reviewedPaths, reviewStats } from "./git-diff";
import { dirname, join, relative, sep } from "node:path";
import { getConfig } from "../../lib/config";
import {
  implementationLimits,
  isValidGitBranchName,
  type ImplementationDiffStats,
} from "../../../shared/schemas/implementations";
import { GitFailure, gitFailureReason } from "./diagnostics";
import { buildHardenedGitEnv, killGitChildGroup } from "./git";
import { recordDiagnostic } from "../audit/diagnostics";

const UUID_RE = /^[a-f0-9-]{36}$/;
const OBJECT_ID = /^(?!0+$)(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

function assertUuidPath(value: string, label: string) {
  if (!UUID_RE.test(value)) throw new Error(`Invalid ${label}`);
}

function implementationWorkspaceRoot(
  orgId: string,
  projectId: string,
  implementationId: string,
): string {
  assertUuidPath(orgId, "orgId");
  assertUuidPath(projectId, "projectId");
  assertUuidPath(implementationId, "implementationId");
  return join(
    getConfig().implementation.workspacesDir,
    orgId,
    projectId,
    implementationId,
  );
}

export function implementationWorkspacePath(
  orgId: string,
  projectId: string,
  implementationId: string,
  repositoryId: string,
  generation?: string | null,
  resource?: string | null,
): string {
  assertUuidPath(repositoryId, "repositoryId");
  if (resource) assertUuidPath(resource, "resource");
  if (generation) assertUuidPath(generation, "generation");
  return join(
    implementationWorkspaceRoot(orgId, projectId, implementationId),
    ...(resource ? ["resources", resource] : []),
    ...(generation ? ["versions", generation] : []),
    repositoryId,
  );
}

function implementationGitDirRoot(
  orgId: string,
  projectId: string,
  implementationId: string,
): string {
  assertUuidPath(orgId, "orgId");
  assertUuidPath(projectId, "projectId");
  assertUuidPath(implementationId, "implementationId");
  return join(
    getConfig().filesDir,
    "impl-git",
    orgId,
    projectId,
    implementationId,
  );
}

function resolveProtectedGitDir(workspaceDir: string): string | null {
  const rel = relative(getConfig().implementation.workspacesDir, workspaceDir);
  if (!rel || rel.startsWith("..")) return null;
  const parts = rel.split(sep);
  const scoped = parts[3] === "resources" && UUID_RE.test(parts[4] ?? "");
  const offset = scoped ? 5 : 3;
  if (
    parts.length === offset + 3 &&
    parts[offset] === "versions" &&
    UUID_RE.test(parts[offset + 1]!)
  )
    parts.splice(offset, 2);
  if (
    parts.length !== offset + 1 ||
    !parts.every((part, index) => (scoped && index === 3) || UUID_RE.test(part))
  )
    return null;
  return join(getConfig().filesDir, "impl-git", ...parts);
}

async function hasPath(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function workspaceExists(dir: string): Promise<boolean> {
  const protectedGitDir = resolveProtectedGitDir(dir);
  return !!protectedGitDir && (await hasPath(protectedGitDir)) && hasPath(dir);
}

export async function removeImplementationWorkspace(
  orgId: string,
  projectId: string,
  implementationId: string,
): Promise<void> {
  await Promise.all([
    rm(implementationWorkspaceRoot(orgId, projectId, implementationId), {
      recursive: true,
      force: true,
    }),
    rm(implementationGitDirRoot(orgId, projectId, implementationId), {
      recursive: true,
      force: true,
    }),
  ]);
}

function buildGitEnv(remote?: {
  url: string;
  username: string;
  token: string;
}): NodeJS.ProcessEnv {
  return buildHardenedGitEnv({
    remote,
    extraEnv: {
      GIT_AUTHOR_NAME: "ForgIA",
      GIT_AUTHOR_EMAIL: "forgia@local.invalid",
      GIT_COMMITTER_NAME: "ForgIA",
      GIT_COMMITTER_EMAIL: "forgia@local.invalid",
    },
  });
}

async function runGitCommand(
  cwd: string,
  args: string[],
  options: {
    remote?: { url: string; username: string; token: string };
    timeoutMs?: number;
    maxBytes?: number;
    allowNonZero?: boolean;
    useRawArgs?: boolean;
    indexFile?: string;
    signal?: AbortSignal;
  } = {},
): Promise<{ stdout: Buffer; stderr: string; code: number | null }> {
  const timeoutMs = options.timeoutMs ?? 60_000;
  const maxBytes = options.maxBytes ?? 4 * 1024 * 1024;
  let effectiveArgs = args;
  if (!options.useRawArgs) {
    const protectedGitDir = resolveProtectedGitDir(cwd);
    // Pass the protected path even when missing. Never discover .git in the worktree.
    if (!protectedGitDir) throw new GitFailure("unknown");
    effectiveArgs = ["--git-dir", protectedGitDir, "--work-tree", cwd, ...args];
  }
  options.signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn("git", effectiveArgs, {
      cwd,
      env: {
        ...buildGitEnv(options.remote),
        GIT_OPTIONAL_LOCKS: "0",
        ...(options.indexFile ? { GIT_INDEX_FILE: options.indexFile } : {}),
      },
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    const outChunks: Buffer[] = [];
    let outBytes = 0;
    let stderr = "";
    let failed = false;
    let reason: "timeout" | "limit" | "unknown" = "unknown";
    const killGroup = () => {
      failed = true;
      killGitChildGroup(child.pid, () => child.kill("SIGKILL"));
    };
    const timer = setTimeout(() => {
      reason = "timeout";
      killGroup();
    }, timeoutMs);
    options.signal?.addEventListener("abort", killGroup, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      outBytes += chunk.length;
      if (outBytes <= maxBytes) outChunks.push(Buffer.from(chunk));
      else {
        reason = "limit";
        killGroup();
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-16_384);
    });
    child.on("error", () => {
      failed = true;
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", killGroup);
      if (failed || (code !== 0 && !options.allowNonZero)) {
        const mapped =
          reason === "timeout"
            ? "timeout"
            : reason === "limit"
              ? "limit"
              : gitFailureReason(stderr);
        reject(new GitFailure(mapped));
        return;
      }
      resolve({
        stdout: Buffer.concat(outChunks),
        stderr,
        code,
      });
    });
  });
}

async function sanitizeAndPrepareWorktree(
  dir: string,
  signal: AbortSignal,
  root = true,
): Promise<void> {
  signal.throwIfAborted();
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    signal.throwIfAborted();
    if (root && entry.name === AI_EXCLUSION_FILE && !entry.isFile())
      throw Error("workspace-invalid-policy");
    const full = join(dir, entry.name);
    if (entry.isSymbolicLink()) await rm(full);
    else if (entry.isDirectory())
      await sanitizeAndPrepareWorktree(full, signal, false);
  }
}

function resourceRoots(
  orgId: string,
  projectId: string,
  implementationId: string,
  resourceId: string,
) {
  assertUuidPath(resourceId, "resource");
  return [
    implementationWorkspaceRoot(orgId, projectId, implementationId),
    implementationGitDirRoot(orgId, projectId, implementationId),
  ].map((root) => join(root, "resources", resourceId));
}

export async function reserveCloneResource(
  orgId: string,
  projectId: string,
  implementationId: string,
  resourceId: string,
) {
  for (const root of resourceRoots(
    orgId,
    projectId,
    implementationId,
    resourceId,
  )) {
    await mkdir(dirname(root), { recursive: true, mode: 0o700 });
    await mkdir(root, { mode: 0o700 });
  }
}

export async function discardCloneResource(
  orgId: string,
  projectId: string,
  implementationId: string,
  resourceId: string,
) {
  for (const root of resourceRoots(
    orgId,
    projectId,
    implementationId,
    resourceId,
  ))
    await rm(root, { recursive: true, force: true });
}

export async function cloneImplementationWorkspace(params: {
  orgId: string;
  projectId: string;
  implementationId: string;
  repositoryId: string;
  resourceId: string;
  signal: AbortSignal;
  url: string;
  username: string;
  token: string;
  baseBranch: string;
  branchName: string;
}): Promise<{ workspaceDir: string; baseCommit: string }> {
  if (!isValidGitBranchName(params.branchName)) {
    throw new Error("branch-invalid");
  }
  const target = implementationWorkspacePath(
    params.orgId,
    params.projectId,
    params.implementationId,
    params.repositoryId,
    null,
    params.resourceId,
  );
  const gitDir = resolveProtectedGitDir(target)!;
  // Never reuse or remove a previous attempt's checkout. The parent is
  // reserved once, and never recreated here after retirement.
  const { signal } = params;
  signal.throwIfAborted();
  await mkdir(target, { mode: 0o700 });
  try {
    await runGitCommand(
      dirname(target),
      [
        "clone",
        "--depth=1",
        "--single-branch",
        "--separate-git-dir",
        gitDir,
        "--branch",
        params.baseBranch,
        "--",
        params.url,
        target,
      ],
      {
        signal,
        remote: {
          url: params.url,
          username: params.username,
          token: params.token,
        },
        timeoutMs: 180_000,
        maxBytes: 1024 * 1024,
        useRawArgs: true,
      },
    );
    // Remove the .git pointer file from the worktree immediately so impl-worker never sees host paths
    // or any .git metadata; ForgIA always passes --git-dir=<gitDir> --work-tree=<target> explicitly.
    await rm(join(target, ".git"), { recursive: true, force: true });
    await chmod(gitDir, 0o700).catch(() => undefined);
    const headResult = await runGitCommand(target, ["rev-parse", "HEAD"], {
      signal,
      timeoutMs: 15_000,
    });
    const baseCommit = headResult.stdout.toString("ascii").trim();
    if (!OBJECT_ID.test(baseCommit)) {
      throw new GitFailure("unknown");
    }
    // Create local implementation branch and strip remote URL so metadata never holds URL/credentials.
    await runGitCommand(target, ["checkout", "-B", params.branchName], {
      signal,
      timeoutMs: 15_000,
    });
    await runGitCommand(target, ["remote", "remove", "origin"], {
      signal,
      timeoutMs: 15_000,
    });
    await sanitizeAndPrepareWorktree(target, signal);
    return { workspaceDir: target, baseCommit };
  } catch (error) {
    signal.throwIfAborted();
    recordDiagnostic({
      source: "server",
      kind: "handled",
      referenceId: params.implementationId,
      event: "git-impl-clone-failed",
      category: error instanceof GitFailure ? error.reason : "unknown",
      summary: "Clone workspace implementazione non riuscito",
      operation: {
        area: "git",
        name: "git.impl.clone",
        targetType: "repository",
        targetId: params.repositoryId,
      },
      extraSecrets: [params.token, params.username, params.url],
      error,
    });
    throw error;
  }
}

export async function switchWorkspaceBranch(
  workspaceDir: string,
  branchName: string,
): Promise<void> {
  if (!isValidGitBranchName(branchName)) throw new Error("branch-invalid");
  await runGitCommand(workspaceDir, ["branch", "-M", branchName], {
    timeoutMs: 15_000,
  });
}

export function parsePorcelainZPaths(output: Buffer): {
  all: string[];
  untracked: string[];
} {
  const entries = output.toString("utf8").split("\0").filter(Boolean);
  const all: string[] = [];
  const untracked: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry.length < 4) continue;
    const status = entry.slice(0, 2);
    const filePath = entry.slice(3);
    if (filePath) {
      all.push(filePath);
      if (status === "??") untracked.push(filePath);
    }
    // In -z mode, rename/copy entries emit the original path as the next NUL-separated token.
    if (status[0] === "R" || status[0] === "C") {
      i += 1;
    }
  }
  return { all, untracked };
}

async function assertNoAddedSymlinks(workspaceDir: string): Promise<void> {
  const status = await runGitCommand(
    workspaceDir,
    ["status", "--porcelain", "-z", "-uall", "--no-renames"],
    { timeoutMs: 30_000, maxBytes: 4 * 1024 * 1024 },
  );
  const { all, untracked } = parsePorcelainZPaths(status.stdout);
  const additions = new Set(untracked);
  for (const rel of all) {
    const info = await lstat(join(workspaceDir, rel)).catch(() => null);
    if (info?.isSymbolicLink()) {
      if (!additions.has(rel)) throw new Error("review-unsupported-mode");
      await rm(join(workspaceDir, rel), { force: true });
    }
  }
}

async function workspaceTree(workspaceDir: string, baseCommit: string) {
  const gitDir = resolveProtectedGitDir(workspaceDir);
  if (!gitDir || !OBJECT_ID.test(baseCommit))
    throw new Error("review-base-invalid");
  const scratch = await mkdtemp(join(gitDir, "review-"));
  const options = { indexFile: join(scratch, "index"), timeoutMs: 30_000 };
  try {
    // A fresh index avoids inheriting staged files or stale stat information.
    await runGitCommand(workspaceDir, ["read-tree", baseCommit], options);
    await runGitCommand(workspaceDir, ["add", "-A", "--", "."], options);
    const tree = (
      await runGitCommand(workspaceDir, ["write-tree"], options)
    ).stdout
      .toString("ascii")
      .trim();
    if (!OBJECT_ID.test(tree)) throw new Error("review-tree-invalid");
    return tree;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function readWorkspaceDiff(
  workspaceDir: string,
  baseCommit: string,
  rules: readonly string[] = [],
): Promise<{
  stats: ImplementationDiffStats;
  diffText: string;
  headCommit: string;
}> {
  if (!OBJECT_ID.test(baseCommit)) throw new Error("base-commit-invalid");
  await assertNoAddedSymlinks(workspaceDir);
  const tree = await workspaceTree(workspaceDir, baseCommit);
  const diff = (flags: string[], maxBytes = 2 * 1024 * 1024) =>
    runGitCommand(
      workspaceDir,
      [
        "-c",
        "core.quotePath=false",
        "diff",
        "--no-color",
        "--no-textconv",
        "--no-ext-diff",
        "--no-renames",
        ...flags,
        baseCommit,
        tree,
        "--",
      ],
      { timeoutMs: 30_000, maxBytes },
    );
  const paths = reviewedPaths((await diff(["--raw", "-z"])).stdout, rules);
  const { binary, ...counts } = reviewStats(
    (await diff(["--numstat", "-z"])).stdout,
    paths,
  );
  let truncated = false;
  let diffText = "";
  try {
    const { stdout } = await diff(
      ["--full-index"],
      implementationLimits.maxDiffBytesPerRepo,
    );
    if (!isUtf8(stdout) || stdout.includes(0))
      throw new Error("review-patch-invalid");
    diffText = stdout.toString("utf8");
  } catch (error) {
    if (!(error instanceof GitFailure && error.reason === "limit")) throw error;
    truncated = true;
    diffText = "[Diff troncato oltre il limite di 2 MiB]";
  }
  if (paths.size && !diffText) throw new Error("review-output-incomplete");
  return {
    stats: {
      ...counts,
      truncated,
      diffDigest: diffDigest(diffText),
      ...(!binary && !truncated ? { reviewTree: tree } : {}),
    },
    diffText,
    headCommit: baseCommit,
  };
}

type WorkspaceReview = {
  baseCommit: string;
  stats: ImplementationDiffStats;
  diffText: string;
};

export async function verifiedWorkspaceTree(
  workspaceDir: string,
  review: WorkspaceReview,
) {
  const { baseCommit, stats, diffText } = review;
  const tree = stats.reviewTree;
  if (
    !tree ||
    stats.truncated ||
    !OBJECT_ID.test(tree) ||
    stats.diffDigest !== diffDigest(diffText) ||
    !!stats.filesChanged !== !!diffText ||
    (await workspaceTree(workspaceDir, baseCommit)) !== tree
  ) {
    throw new Error("review-invalid");
  }
  return tree;
}

// Only the exit code crosses the boundary. Git may print complete source
// lines, paths or credentials in its diagnostics. Never forward that output.
export async function checkGitPatch(
  workspaceDir: string,
  baseCommit: string,
  tree: string,
  signal?: AbortSignal,
) {
  if (!OBJECT_ID.test(baseCommit) || !OBJECT_ID.test(tree))
    throw new Error("review-invalid");
  return (
    await runGitCommand(
      workspaceDir,
      [
        "diff",
        "--no-color",
        "--no-textconv",
        "--no-ext-diff",
        "--no-renames",
        "--check",
        baseCommit,
        tree,
        "--",
      ],
      { timeoutMs: 15000, maxBytes: 64 * 1024, allowNonZero: true, signal },
    )
  ).code;
}

export async function commitWorkspaceChanges(
  workspaceDir: string,
  branchName: string,
  message: string,
  review: WorkspaceReview,
): Promise<{ commitSha: string; committed: boolean }> {
  if (!isValidGitBranchName(branchName)) throw new Error("branch-invalid");
  const { baseCommit, stats } = review;
  const tree = await verifiedWorkspaceTree(workspaceDir, review);
  if (!stats.filesChanged) return { commitSha: baseCommit, committed: false };
  // The message is supplied at approval time. Never read the worktree for the
  // commit: its parent and all bytes and modes come from the reviewed objects.
  const result = await runGitCommand(
    workspaceDir,
    ["commit-tree", tree, "-p", baseCommit, "-m", message.slice(0, 240)],
    { timeoutMs: 30_000 },
  );
  const commitSha = result.stdout.toString("ascii").trim();
  if (!OBJECT_ID.test(commitSha)) throw new Error("review-commit-invalid");
  const actual = await runGitCommand(workspaceDir, [
    "rev-parse",
    "--verify",
    commitSha + "^{tree}",
  ]);
  if (actual.stdout.toString("ascii").trim() !== tree)
    throw new Error("review-commit-invalid");
  return { commitSha, committed: true };
}

export async function verifyRemoteBranch(params: {
  url: string;
  username: string;
  token: string;
  branchName: string;
}): Promise<string | null> {
  if (!isValidGitBranchName(params.branchName))
    throw new Error("branch-invalid");
  const tmpDir = dirname(getConfig().implementation.workspacesDir);
  await mkdir(tmpDir, { recursive: true });
  const output = await runGitCommand(
    tmpDir,
    [
      "ls-remote",
      "--heads",
      "--",
      params.url,
      `refs/heads/${params.branchName}`,
    ],
    {
      remote: {
        url: params.url,
        username: params.username,
        token: params.token,
      },
      timeoutMs: 30_000,
      maxBytes: 256 * 1024,
      useRawArgs: true,
    },
  );
  const line = output.stdout
    .toString("utf8")
    .split("\n")
    .find(
      (entry) => entry.split("\t")[1] === `refs/heads/${params.branchName}`,
    );
  if (!line) return null;
  const sha = line.split("\t")[0]?.trim() || "";
  if (!OBJECT_ID.test(sha)) throw new GitFailure("unknown");
  return sha;
}

export async function pushWorkspaceBranch(params: {
  authorize: () => Promise<boolean>;
  implementationId: string;
  repositoryId: string;
  workspaceDir: string;
  url: string;
  username: string;
  token: string;
  branchName: string;
  commitSha: string;
}): Promise<
  | { outcome: "pushed" }
  | { outcome: "refused"; errorCode: "git-branch-exists" | "git-push-failed" }
  | { outcome: "uncertain"; errorCode: "git-push-uncertain" }
> {
  if (!isValidGitBranchName(params.branchName)) {
    return { outcome: "refused", errorCode: "git-push-failed" };
  }
  if (!OBJECT_ID.test(params.commitSha)) {
    return { outcome: "refused", errorCode: "git-push-failed" };
  }
  // Never overwrite or delete an existing remote branch (VIN-001).
  try {
    const existing = await verifyRemoteBranch({
      url: params.url,
      username: params.username,
      token: params.token,
      branchName: params.branchName,
    });
    if (existing) {
      return { outcome: "refused", errorCode: "git-branch-exists" };
    }
    if (!(await params.authorize())) {
      return { outcome: "refused", errorCode: "git-push-failed" };
    }
  } catch (error) {
    recordDiagnostic({
      source: "server",
      kind: "handled",
      referenceId: params.implementationId,
      event: "git-impl-push-preflight-failed",
      category: error instanceof GitFailure ? error.reason : "unknown",
      summary: "Verifica branch remoto prima del push non riuscita",
      operation: {
        area: "git",
        name: "git.impl.push.preflight",
        targetType: "repository",
        targetId: params.repositoryId,
      },
      extraSecrets: [params.token, params.username, params.url],
      error,
    });
    return { outcome: "refused", errorCode: "git-push-failed" };
  }

  // An empty expected value requires absence even for a fast-forward after preflight.
  const ref = `refs/heads/${params.branchName}`;
  const refspec = `${params.commitSha}:${ref}`;
  const result = await runGitCommand(
    params.workspaceDir,
    [
      "push",
      "--porcelain",
      "--no-follow-tags",
      `--force-with-lease=${ref}:`,
      "--",
      params.url,
      refspec,
    ],
    {
      remote: {
        url: params.url,
        username: params.username,
        token: params.token,
      },
      timeoutMs: 120_000,
      maxBytes: 256 * 1024,
      allowNonZero: true,
    },
  ).catch((error) => {
    recordDiagnostic({
      source: "server",
      kind: "handled",
      referenceId: params.implementationId,
      event: "git-impl-push-uncertain",
      category: error instanceof GitFailure ? error.reason : "timeout",
      summary: "Esito push Git incerto: richiesta riconciliazione manuale",
      operation: {
        area: "git",
        name: "git.impl.push",
        targetType: "repository",
        targetId: params.repositoryId,
      },
      extraSecrets: [params.token, params.username, params.url],
      error,
    });
    return null;
  });

  if (!result) {
    return { outcome: "uncertain", errorCode: "git-push-uncertain" };
  }
  // Git exits successfully for an already up-to-date branch as well.
  const status = result.stdout
    .toString("utf8")
    .split("\n")
    .map((line) => line.split("\t"))
    .find(([, target]) => target === refspec);
  if (result.code === 0 && status?.[0] === "*") {
    return { outcome: "pushed" };
  }
  if (
    status?.[0] === "=" ||
    (status?.[0] === "!" && status[2] === "[rejected] (stale info)")
  ) {
    return { outcome: "refused", errorCode: "git-branch-exists" };
  }
  if (
    status?.[0] === "!" &&
    /^\[(?:remote )?rejected\]/.test(status[2] ?? "")
  ) {
    return { outcome: "refused", errorCode: "git-push-failed" };
  }
  // Network/reset/ambiguous failure after push started => uncertain (ADR-0003).
  return { outcome: "uncertain", errorCode: "git-push-uncertain" };
}
