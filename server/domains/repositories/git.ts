import { spawn } from "node:child_process";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

export interface GitDiagnosticContext {
  operation?: "probe" | "create" | "update" | "synchronize" | "check";
  projectId?: string;
  repositoryId?: string;
}

export async function remoteGit(
  url: string,
  username: string,
  token: string,
  sync?: { branch: string; previousOid: string | null; checkOnly?: boolean },
  gitContext?: GitDiagnosticContext,
): Promise<RepositoryProbe & { snapshot?: Buffer; headOid?: string }> {
  const started = Date.now();
  const directory = await mkdtemp(join(tmpdir(), "forgia-git-"));
  let currentStep: "ls-remote" | "clone" | "rev-parse" | "archive" =
    "ls-remote";
  let lastExitCode: number | null = null;
  let lastSignal: string | null = null;
  async function run(
    step: typeof currentStep,
    args: string[],
    maxBytes = 1024 * 1024,
  ) {
    currentStep = step;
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
      GIT_CONFIG_COUNT: String(settings.length + 1),
      FORGIA_GIT_USER: username,
      FORGIA_GIT_HOST: new URL(url).host,
      FORGIA_GIT_PATH: decodeURIComponent(new URL(url).pathname).replace(
        /^\//,
        "",
      ),
      FORGIA_GIT_TOKEN: token,
    };
    settings.forEach(([key, value], index) => {
      env[`GIT_CONFIG_KEY_${index}`] = key;
      env[`GIT_CONFIG_VALUE_${index}`] = value;
    });
    env[`GIT_CONFIG_KEY_${settings.length}`] = "credential.helper";
    env[`GIT_CONFIG_VALUE_${settings.length}`] = helper;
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
        try {
          if (process.platform !== "win32" && child.pid)
            process.kill(-child.pid, "SIGKILL");
          else child.kill("SIGKILL");
        } catch {
          /* The process may have just exited. */
        }
      };
      const timer = setTimeout(() => {
        reason = "timeout";
        stop();
      }, 30000);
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
    let snapshot: Buffer | undefined, headOid: string | undefined;
    if (sync) {
      if (!branches.includes(sync.branch)) throw new GitFailure("branch");
      headOid = oids.get(sync.branch)!;
      if (!sync.checkOnly && headOid !== sync.previousOid) {
        const checkout = join(directory, "snapshot.git");
        await run("clone", [
          "clone",
          "--bare",
          "--depth=1",
          "--single-branch",
          "--branch",
          sync.branch,
          "--",
          url,
          checkout,
        ]);
        headOid = (
          await run("rev-parse", ["--git-dir=" + checkout, "rev-parse", "HEAD"])
        )
          .toString("ascii")
          .trim();
        // A synchronization preserves tracked files verbatim, including export-ignored files.
        await mkdir(join(checkout, "info"), { recursive: true });
        await writeFile(
          join(checkout, "info", "attributes"),
          "* -export-ignore -export-subst\n",
        );
        snapshot = await run(
          "archive",
          ["--git-dir=" + checkout, "archive", "--format=tar", "HEAD"],
          50 * 1024 * 1024,
        );
      }
    }
    return {
      snapshot,
      headOid,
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
    await rm(directory, { recursive: true, force: true });
  }
}
