import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  access,
  chmod,
  mkdtemp,
  mkdir,
  readdir,
  rename,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { getConfig } from "../../lib/config";
import { fail } from "../../lib/security";
import type { RepositoryProbe } from "../../../shared/schemas/repositories";
import {
  GitFailure,
  gitFailureMessages,
  gitFailureReason,
} from "./diagnostics";
import { recordDiagnostic } from "../audit/diagnostics";
const helper =
  '!f() { if test "$1" = get; then protocol=; host=; path=; while IFS="=" read -r key value; do case "$key" in protocol) protocol="$value";; host) host="$value";; path) path="$value";; esac; done; if test "$protocol" = https && test "$host" = "$FORGIA_GIT_HOST" && test "$path" = "$FORGIA_GIT_PATH"; then printf "%s\\n" "username=$FORGIA_GIT_USER" "password=$FORGIA_GIT_TOKEN"; fi; fi; }; f';

export function buildHardenedGitEnv(params: {
  remote?: { url: string; username: string; token: string };
  extraEnv?: NodeJS.ProcessEnv;
}): NodeJS.ProcessEnv {
  const config: Record<string, string> = {
    "credential.helper": "",
    "credential.useHttpPath": "true",
    "protocol.allow": "never",
    "protocol.https.allow": "always",
    "http.followRedirects": "false",
    "http.sslVerify": "true",
    "http.lowSpeedLimit": "1",
    "http.lowSpeedTime": "15",
    "core.hooksPath": "/dev/null",
    "core.symlinks": "false",
  };
  if (process.env.FORGIA_GIT_CA_FILE)
    config["http.sslCAInfo"] = process.env.FORGIA_GIT_CA_FILE;
  const settings = Object.entries(config);
  // No inherited Git traces, helpers, proxies, config, or shell interpolation of input.
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    LANG: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "/bin/false",
    ...params.extraEnv,
  };
  settings.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
  });
  let count = settings.length;
  if (params.remote && params.remote.token) {
    const parsed = new URL(params.remote.url);
    env.FORGIA_GIT_USER = params.remote.username;
    env.FORGIA_GIT_HOST = parsed.host;
    env.FORGIA_GIT_PATH = decodeURIComponent(parsed.pathname).replace(
      /^\//,
      "",
    );
    env.FORGIA_GIT_TOKEN = params.remote.token;
    env[`GIT_CONFIG_KEY_${count}`] = "credential.helper";
    env[`GIT_CONFIG_VALUE_${count}`] = helper;
    count += 1;
  }
  env.GIT_CONFIG_COUNT = String(count);
  return env;
}

export function killGitChildGroup(
  pid: number | undefined,
  fallback: () => void,
) {
  try {
    if (process.platform !== "win32" && pid) process.kill(-pid, "SIGKILL");
    else fallback();
  } catch {
    /* The process may have just exited. */
  }
}

export interface GitDiagnosticContext {
  operation?: "probe" | "create" | "update" | "synchronize" | "check";
  projectId?: string;
  repositoryId?: string;
}

const uuidPattern = /^[a-f0-9-]{36}$/;

export function repositoryCheckoutPath(
  companyId: string,
  projectId: string,
  repositoryId: string,
): string {
  if (
    !uuidPattern.test(companyId) ||
    !uuidPattern.test(projectId) ||
    !uuidPattern.test(repositoryId)
  )
    throw new Error("Invalid repository checkout path");
  return join(getConfig().reposDir, companyId, projectId, repositoryId);
}

export async function hasRepositoryCheckout(
  companyId: string,
  projectId: string,
  repositoryId: string,
): Promise<boolean> {
  try {
    await access(repositoryCheckoutPath(companyId, projectId, repositoryId));
    return true;
  } catch {
    return false;
  }
}

export async function removeRepositoryCheckout(
  companyId: string,
  projectId: string,
  repositoryId: string,
): Promise<void> {
  await rm(repositoryCheckoutPath(companyId, projectId, repositoryId), {
    recursive: true,
    force: true,
  });
}

export async function removeProjectCheckouts(
  companyId: string,
  projectId: string,
): Promise<void> {
  if (!uuidPattern.test(companyId) || !uuidPattern.test(projectId))
    throw new Error("Invalid project checkout path");
  await rm(join(getConfig().reposDir, companyId, projectId), {
    recursive: true,
    force: true,
  });
}

async function sanitizeCheckoutTree(dir: string): Promise<void> {
  await chmod(dir, 0o755);
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      await rm(full, { force: true });
    } else if (entry.isDirectory()) {
      await sanitizeCheckoutTree(full);
    } else if (entry.isFile()) {
      await chmod(full, 0o644);
    }
  }
}

interface SwappedCheckout {
  commit: () => Promise<void>;
  rollback: () => Promise<void>;
}

async function swapDirectory(
  staging: string,
  target: string,
): Promise<SwappedCheckout> {
  const backup = join(dirname(target), `.backup-${randomUUID()}`);
  let hadPrevious = false;
  try {
    await access(target);
    await rename(target, backup);
    hadPrevious = true;
  } catch {
    hadPrevious = false;
  }
  try {
    await rename(staging, target);
  } catch (error) {
    if (hadPrevious) await rename(backup, target).catch(() => undefined);
    throw error;
  }
  return {
    commit: async () => {
      if (hadPrevious)
        await rm(backup, { recursive: true, force: true }).catch(
          () => undefined,
        );
    },
    rollback: async () => {
      await rm(target, { recursive: true, force: true }).catch(() => undefined);
      if (hadPrevious) await rename(backup, target).catch(() => undefined);
    },
  };
}

export async function remoteGit(
  url: string,
  username: string,
  token: string,
  sync?: {
    branch: string;
    previousOid: string | null;
    checkOnly?: boolean;
    checkoutDir?: string;
  },
  gitContext?: GitDiagnosticContext,
): Promise<
  RepositoryProbe & {
    headOid?: string;
    checkoutUpdated?: boolean;
    publishCheckout?: () => Promise<void>;
    commitCheckout?: () => Promise<void>;
    rollbackCheckout?: () => Promise<void>;
  }
> {
  const started = Date.now();
  const directory = await mkdtemp(join(tmpdir(), "forgia-git-"));
  let currentStep: "ls-remote" | "clone" | "rev-parse" = "ls-remote";
  let lastExitCode: number | null = null;
  let lastSignal: string | null = null;
  async function run(
    step: typeof currentStep,
    args: string[],
    maxBytes = 1024 * 1024,
    timeoutMs = 30000,
  ) {
    currentStep = step;
    const env = buildHardenedGitEnv({
      remote: { url, username, token },
    });
    return new Promise<Buffer>((resolve, reject) => {
      const child = spawn("git", args, {
        cwd: directory,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
      let output: Buffer[] = [],
        size = 0,
        failed = false;
      let reason: keyof typeof gitFailureMessages = "unknown";
      let diagnostic = "";
      const stop = () => {
        failed = true;
        killGitChildGroup(child.pid, () => child.kill("SIGKILL"));
      };
      const timer = setTimeout(() => {
        reason = "timeout";
        stop();
      }, timeoutMs);
      child.stdout.on("data", (chunk) => {
        size += chunk.length;
        if (size <= maxBytes) output.push(Buffer.from(chunk));
        if (size > maxBytes) {
          reason = "limit";
          stop();
        }
      });
      // Inspect a bounded transient buffer; never log or return remote diagnostics.
      child.stderr.on("data", (chunk) => {
        diagnostic = (diagnostic + chunk.toString()).slice(-16384);
      });
      child.on("error", () => {
        failed = true;
      });
      child.on("close", (code, signal) => {
        clearTimeout(timer);
        lastExitCode = code;
        lastSignal = signal;
        if (code !== 0 || failed) {
          if (reason === "unknown") reason = gitFailureReason(diagnostic);
          diagnostic = "";
          reject(new GitFailure(reason));
        } else resolve(Buffer.concat(output));
      });
    });
  }
  try {
    const output = await run("ls-remote", [
      "ls-remote",
      "--symref",
      "--",
      url,
      "HEAD",
      "refs/heads/*",
    ]);
    const branches: string[] = [];
    const oids = new Map<string, string>();
    let defaultBranch: string | null = null;
    for (const line of output.toString("utf8").split("\n")) {
      const sym = line.match(/^ref: refs\/heads\/(.+)\tHEAD$/);
      if (sym) defaultBranch = sym[1]!;
      const ref = line.match(/^([a-f0-9]{40,64})\trefs\/heads\/(.+)$/);
      if (ref) {
        branches.push(ref[2]!);
        oids.set(ref[2]!, ref[1]!);
      }
    }
    let headOid: string | undefined;
    let checkoutUpdated = false;
    let candidate: { staging: string; target: string } | undefined;
    let swapped: SwappedCheckout | undefined;
    if (sync) {
      if (!branches.includes(sync.branch)) throw new GitFailure("branch");
      headOid = oids.get(sync.branch)!;
      if (!sync.checkOnly && headOid !== sync.previousOid && sync.checkoutDir) {
        const parent = dirname(sync.checkoutDir);
        await mkdir(parent, { recursive: true, mode: 0o755 });
        await chmod(parent, 0o755);
        const staging = await mkdtemp(join(parent, ".staging-"));
        try {
          await run(
            "clone",
            [
              "clone",
              "--depth=1",
              "--single-branch",
              "--branch",
              sync.branch,
              "--",
              url,
              staging,
            ],
            1024 * 1024,
            120000,
          );
          headOid = (
            await run("rev-parse", [
              "--git-dir=" + join(staging, ".git"),
              "rev-parse",
              "HEAD",
            ])
          )
            .toString("ascii")
            .trim();
          await rm(join(staging, ".git"), { recursive: true, force: true });
          await sanitizeCheckoutTree(staging);
          candidate = { staging, target: sync.checkoutDir };
          checkoutUpdated = true;
        } catch (error) {
          await rm(staging, { recursive: true, force: true }).catch(
            () => undefined,
          );
          throw error;
        }
      }
    }
    return {
      headOid,
      checkoutUpdated,
      // The service publishes only after validating the lease, revision and
      // permissions under the project lock. Failed candidates remain private.
      ...(candidate && {
        publishCheckout: async () => {
          swapped = await swapDirectory(candidate.staging, candidate.target);
        },
        commitCheckout: async () => {
          await swapped?.commit();
        },
        rollbackCheckout: async () => {
          if (swapped) await swapped.rollback();
          else
            await rm(candidate.staging, { recursive: true, force: true }).catch(
              () => undefined,
            );
        },
      }),
      branches: branches.sort(),
      defaultBranch,
      empty: branches.length === 0,
    };
  } catch (error) {
    const reason = error instanceof GitFailure ? error.reason : "unknown";
    const operationName =
      gitContext?.operation || (sync ? "synchronize" : "verify-access");
    console.warn("[forgia:git]", {
      reason,
      operation: sync ? "synchronize" : "verify-access",
    });
    recordDiagnostic({
      source: "server",
      kind: "handled",
      referenceId: gitContext?.repositoryId,
      event: "git-operation-failed",
      category: reason,
      summary: `Operazione Git (${operationName}, fase ${currentStep}) non riuscita: ${reason}`,
      operation: {
        area: "git",
        name: `git.${operationName}`,
        step: currentStep,
        targetType: gitContext?.repositoryId ? "repository" : undefined,
        targetId: gitContext?.repositoryId,
        durationMs: Date.now() - started,
      },
      external: {
        service: "git",
        operation: currentStep,
        ...(lastExitCode !== null ? { code: `exit-${lastExitCode}` } : {}),
        ...(lastSignal ? { outcome: lastSignal } : {}),
      },
      input: {
        fields: {
          ...(gitContext?.projectId ? { projectId: gitContext.projectId } : {}),
          ...(gitContext?.repositoryId
            ? { repositoryId: gitContext.repositoryId }
            : {}),
          ...(sync?.branch ? { referenceBranch: sync.branch } : {}),
        },
        omitted: [
          { field: "url", reason: "repository-url-encrypted-omitted" },
          { field: "credentials", reason: "sensitive-credential" },
          { field: "gitStderr", reason: "may-contain-remote-url-or-tokens" },
        ],
      },
      extraSecrets: [token, username, url],
      error,
    });
    fail(422, gitFailureMessages[reason]);
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(
      () => undefined,
    );
  }
}
