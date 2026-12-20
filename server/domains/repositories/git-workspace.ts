import { spawn } from "node:child_process";
import { access, chmod, lstat, mkdir, readdir, rm } from "node:fs/promises";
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
): string {
  assertUuidPath(repositoryId, "repositoryId");
  return join(
    implementationWorkspaceRoot(orgId, projectId, implementationId),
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
  if (parts.length !== 4 || !parts.every((part) => UUID_RE.test(part))) {
    return null;
  }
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
  return new Promise((resolve, reject) => {
    const child = spawn("git", effectiveArgs, {
      cwd,
      env: buildGitEnv(options.remote),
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

async function sanitizeAndPrepareWorktree(dir: string): Promise<void> {
  // Single pass: remove symlinks and grant gid 1000 (impl-worker sandbox UID 1001) write access.
  await chmod(dir, 0o2775).catch(() => undefined);
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.name === ".git") continue;
    const full = join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      await rm(full, { force: true }).catch(() => undefined);
    } else if (entry.isDirectory()) {
      await sanitizeAndPrepareWorktree(full);
    } else if (entry.isFile()) {
      const info = await lstat(full).catch(() => null);
      if (info) await chmod(full, info.mode | 0o020).catch(() => undefined);
    }
  }
}

export async function cloneImplementationWorkspace(params: {
  orgId: string;
  projectId: string;
  implementationId: string;
  repositoryId: string;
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
  );
  const gitDir = join(
    implementationGitDirRoot(
      params.orgId,
      params.projectId,
      params.implementationId,
    ),
    params.repositoryId,
  );
  // Restrict listing on parent UUID directories inside the shared impl-workspaces volume.
  const workspacesBase = getConfig().implementation.workspacesDir;
  const orgDir = join(workspacesBase, params.orgId);
  const projDir = join(orgDir, params.projectId);
  const implDir = dirname(target);
  await mkdir(implDir, { recursive: true, mode: 0o711 });
  for (const parent of [workspacesBase, orgDir, projDir, implDir]) {
    await chmod(parent, 0o711).catch(() => undefined);
  }
  await mkdir(dirname(gitDir), { recursive: true, mode: 0o700 });
  await rm(target, { recursive: true, force: true });
  await rm(gitDir, { recursive: true, force: true });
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
      timeoutMs: 15_000,
    });
    const baseCommit = headResult.stdout.toString("ascii").trim();
    if (!OBJECT_ID.test(baseCommit)) {
      throw new GitFailure("unknown");
    }
    // Create local implementation branch and strip remote URL so metadata never holds URL/credentials.
    await runGitCommand(target, ["checkout", "-B", params.branchName], {
      timeoutMs: 15_000,
    });
    await runGitCommand(target, ["remote", "remove", "origin"], {
      timeoutMs: 15_000,
      allowNonZero: true,
    });
    await sanitizeAndPrepareWorktree(target);
    return { workspaceDir: target, baseCommit };
  } catch (error) {
    await Promise.all([
      rm(target, { recursive: true, force: true }).catch(() => undefined),
      rm(gitDir, { recursive: true, force: true }).catch(() => undefined),
    ]);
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
    ["status", "--porcelain", "-z", "-uall"],
    { timeoutMs: 30_000, maxBytes: 4 * 1024 * 1024 },
  );
  const { all } = parsePorcelainZPaths(status.stdout);
  for (const rel of all.slice(0, 5000)) {
    const info = await lstat(join(workspaceDir, rel)).catch(() => null);
    if (info?.isSymbolicLink()) {
      await rm(join(workspaceDir, rel), { force: true }).catch(() => undefined);
    }
  }
}

function mapDiffStatus(
  code: string,
): "added" | "modified" | "deleted" | "renamed" | "other" {
  switch (code) {
    case "A":
      return "added";
    case "M":
      return "modified";
    case "D":
      return "deleted";
    case "R":
      return "renamed";
    default:
      return "other";
  }
}

function parseDiffNameStatus(output: Buffer) {
  const statuses = new Map<
    string,
    "added" | "modified" | "deleted" | "renamed" | "other"
  >();
  for (const line of output.toString("utf8").split("\n")) {
    if (!line.trim()) continue;
    const parts = line.split("\t");
    const filePath = parts[parts.length - 1] || "";
    if (filePath) statuses.set(filePath, mapDiffStatus(parts[0]?.[0] || ""));
  }
  return statuses;
}

function parseDiffNumstat(
  output: Buffer,
  statuses: ReturnType<typeof parseDiffNameStatus>,
) {
  const files: ImplementationDiffStats["files"] = [];
  let insertions = 0;
  let deletions = 0;
  for (const line of output.toString("utf8").split("\n")) {
    if (!line.trim()) continue;
    const [rawIns, rawDel, ...rest] = line.split("\t");
    const filePath = rest.join("\t");
    if (!filePath) continue;
    const safeIns = Math.max(0, Number.parseInt(rawIns || "0", 10) || 0);
    const safeDel = Math.max(0, Number.parseInt(rawDel || "0", 10) || 0);
    insertions += safeIns;
    deletions += safeDel;
    if (files.length < 500) {
      files.push({
        path: filePath.slice(0, 1024),
        insertions: safeIns,
        deletions: safeDel,
        status: statuses.get(filePath) ?? "modified",
      });
    }
  }
  return { files, insertions, deletions };
}

export async function readWorkspaceDiff(
  workspaceDir: string,
  baseCommit: string,
): Promise<{
  stats: ImplementationDiffStats;
  diffText: string;
  headCommit: string;
}> {
  if (!OBJECT_ID.test(baseCommit)) {
    throw new Error("base-commit-invalid");
  }
  await assertNoAddedSymlinks(workspaceDir);
  // Stage all workspace changes temporarily into the index ONLY if inspecting untracked files via intent-to-add
  const statusOut = await runGitCommand(
    workspaceDir,
    ["status", "--porcelain", "-z", "-uall"],
    { timeoutMs: 30_000, maxBytes: 4 * 1024 * 1024 },
  );
  const { untracked } = parsePorcelainZPaths(statusOut.stdout);
  if (untracked.length > 0) {
    await runGitCommand(
      workspaceDir,
      ["add", "-N", "--", ...untracked.slice(0, 500)],
      { timeoutMs: 30_000, allowNonZero: true },
    );
  }
  const numstatOut = await runGitCommand(
    workspaceDir,
    ["diff", "--numstat", baseCommit],
    { timeoutMs: 30_000, maxBytes: 2 * 1024 * 1024 },
  );
  const nameStatusOut = await runGitCommand(
    workspaceDir,
    ["diff", "--name-status", baseCommit],
    { timeoutMs: 30_000, maxBytes: 2 * 1024 * 1024 },
  );
  const statuses = parseDiffNameStatus(nameStatusOut.stdout);
  const { files, insertions, deletions } = parseDiffNumstat(
    numstatOut.stdout,
    statuses,
  );
  let truncated = false;
  let diffText = "";
  try {
    const diffOut = await runGitCommand(
      workspaceDir,
      ["diff", "--no-color", baseCommit],
      {
        timeoutMs: 30_000,
        maxBytes: implementationLimits.maxDiffBytesPerRepo,
      },
    );
    diffText = diffOut.stdout.toString("utf8");
  } catch (error) {
    if (error instanceof GitFailure && error.reason === "limit") {
      truncated = true;
      const statOnly = await runGitCommand(
        workspaceDir,
        ["diff", "--stat", baseCommit],
        { timeoutMs: 30_000, allowNonZero: true },
      );
      diffText = `${statOnly.stdout.toString("utf8")}\n\n[Diff troncato oltre il limite di 2 MiB]`;
    } else {
      throw error;
    }
  }
  const headOut = await runGitCommand(workspaceDir, ["rev-parse", "HEAD"], {
    timeoutMs: 15_000,
  });
  const headCommit = headOut.stdout.toString("ascii").trim();
  return {
    stats: {
      filesChanged: Math.max(files.length, statuses.size),
      insertions,
      deletions,
      truncated,
      files,
    },
    diffText,
    headCommit,
  };
}

export async function commitWorkspaceChanges(
  workspaceDir: string,
  branchName: string,
  message: string,
): Promise<{ commitSha: string; committed: boolean }> {
  if (!isValidGitBranchName(branchName)) throw new Error("branch-invalid");
  await assertNoAddedSymlinks(workspaceDir);
  await runGitCommand(workspaceDir, ["add", "-A"], { timeoutMs: 30_000 });
  const staged = await runGitCommand(
    workspaceDir,
    ["diff", "--cached", "--quiet"],
    { timeoutMs: 15_000, allowNonZero: true },
  );
  if (staged.code !== 0) {
    await runGitCommand(
      workspaceDir,
      ["commit", "--no-verify", "-m", message.slice(0, 240)],
      { timeoutMs: 30_000 },
    );
    const head = await runGitCommand(workspaceDir, ["rev-parse", "HEAD"], {
      timeoutMs: 15_000,
    });
    return {
      commitSha: head.stdout.toString("ascii").trim(),
      committed: true,
    };
  }
  const head = await runGitCommand(workspaceDir, ["rev-parse", "HEAD"], {
    timeoutMs: 15_000,
  });
  return { commitSha: head.stdout.toString("ascii").trim(), committed: false };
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
