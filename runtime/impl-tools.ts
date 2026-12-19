import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Type } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { createAiExclusionMatcher } from "../shared/ai-exclusions.ts";
import type { ConfinedRepo } from "./repo-tools.ts";

function selectRepoForWrite(
  repos: ConfinedRepo[],
  rawPath: string,
): { repo: ConfinedRepo; target: string; rel: string } {
  const cleaned = rawPath
    .trim()
    .replace(/^@+/, "")
    .replace(/^(?:\.\/)+/, "");
  if (
    !cleaned ||
    cleaned === "." ||
    cleaned.includes("\0") ||
    cleaned.startsWith("~") ||
    cleaned.includes("\\")
  )
    throw new Error("path-not-allowed");

  let repo: ConfinedRepo | undefined;
  let innerPath = cleaned;
  if (isAbsolute(cleaned)) {
    const abs = resolve(cleaned);
    repo = repos.find(
      (candidate) =>
        abs === candidate.realRoot || abs.startsWith(candidate.realRoot + sep),
    );
    if (!repo) throw new Error("path-not-allowed");
    innerPath = relative(repo.realRoot, abs);
  } else if (repos.length === 1) {
    repo = repos[0]!;
  } else {
    const slash = cleaned.indexOf("/");
    const prefix = slash === -1 ? cleaned : cleaned.slice(0, slash);
    repo = repos.find((candidate) => candidate.alias === prefix);
    if (!repo) throw new Error("path-not-allowed");
    innerPath = slash === -1 ? "" : cleaned.slice(slash + 1);
  }

  if (!innerPath || innerPath === ".") throw new Error("path-not-allowed");
  const candidate = resolve(repo.realRoot, innerPath);
  if (candidate !== repo.realRoot && !candidate.startsWith(repo.realRoot + sep))
    throw new Error("path-not-allowed");
  const rel = relative(repo.realRoot, candidate);
  if (
    !rel ||
    rel.startsWith("..") ||
    rel.split(sep).some((part) => part === ".git" || part === "..")
  )
    throw new Error("path-not-allowed");
  const excluded = createAiExclusionMatcher(repo.rules);
  if (excluded(rel, false)) throw new Error("path-not-allowed");
  return { repo, target: candidate, rel };
}

async function assertNoSymlinkAncestors(repoRoot: string, target: string) {
  const rel = relative(repoRoot, target);
  const parts = rel.split(sep).filter(Boolean);
  let current = repoRoot;
  for (let index = 0; index < parts.length; index++) {
    current = resolve(current, parts[index]!);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink()) throw new Error("path-not-allowed");
      if (index < parts.length - 1 && !info.isDirectory())
        throw new Error("path-not-allowed");
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        return;
      }
      throw error;
    }
  }
  const real = await realpath(current).catch(() => null);
  if (real && real !== repoRoot && !real.startsWith(repoRoot + sep))
    throw new Error("path-not-allowed");
}

function createBudgetedCounter(maxCalls: number) {
  let count = 0;
  return () => {
    count += 1;
    if (maxCalls > 0 && count > maxCalls) throw new Error("tool-limit");
  };
}

function collectDescendantPids(rootPid: number): number[] {
  // Build parent -> children map synchronously from /proc/<pid>/stat so descendants
  // are killed before bash closes even under high CPU load.
  const byParent = new Map<number, number[]>();
  let entries: string[] = [];
  try {
    entries = readdirSync("/proc");
  } catch {
    return [];
  }
  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number.parseInt(name, 10);
    let stat = "";
    try {
      stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    } catch {
      continue;
    }
    const rparen = stat.lastIndexOf(")");
    if (rparen === -1) continue;
    const fields = stat
      .slice(rparen + 2)
      .trim()
      .split(/\s+/);
    const ppid = Number.parseInt(fields[1] || "", 10);
    if (!Number.isInteger(ppid) || ppid <= 0) continue;
    const list = byParent.get(ppid);
    if (list) list.push(pid);
    else byParent.set(ppid, [pid]);
  }
  const result: number[] = [];
  const queue = [rootPid];
  const seen = new Set<number>([rootPid]);
  while (queue.length > 0) {
    const pid = queue.shift()!;
    for (const childPid of byParent.get(pid) ?? []) {
      if (!seen.has(childPid)) {
        seen.add(childPid);
        result.push(childPid);
        queue.push(childPid);
      }
    }
  }
  return result.reverse();
}

export function killProcessTree(pid: number | undefined): void {
  if (!pid || pid <= 0) return;
  const descendants = collectDescendantPids(pid);
  for (const desc of descendants) {
    try {
      process.kill(desc, "SIGKILL");
    } catch {
      /* already exited */
    }
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    /* already exited */
  }
}

export async function normalizeWorkspaceModes(dir: string): Promise<void> {
  // Ensure files/directories created by sandbox UID 1001 stay group-writable/readable by ForgIA (gid 1000)
  // so diff/commit and cleanup never fail with EACCES even if a script ran chmod 0700 or mkdir -m 0755.
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.name === ".git") continue;
    const full = join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      const info = await lstat(full).catch(() => null);
      if (info && (info.mode & 0o2775) !== 0o2775) {
        await chmod(full, info.mode | 0o2770).catch(() => undefined);
      }
      await normalizeWorkspaceModes(full);
    } else if (entry.isFile()) {
      const info = await lstat(full).catch(() => null);
      if (info && (info.mode & 0o060) !== 0o060) {
        await chmod(full, info.mode | 0o060).catch(() => undefined);
      }
    }
  }
}

export function createImplWriteTools(
  repos: ConfinedRepo[],
  maxToolCalls: number,
  options: { allowWrite: boolean; allowBash: boolean; bashTimeoutMs?: number },
): ToolDefinition[] {
  const countCall = createBudgetedCounter(maxToolCalls);
  const tools: ToolDefinition[] = [];

  if (options.allowWrite) {
    tools.push({
      name: "write",
      label: "Scrivi file",
      description:
        "Crea o sovrascrive un file all'interno dei repository assegnati al workspace dell'implementazione.",
      parameters: Type.Object({
        path: Type.String({ description: "Percorso relativo al repository" }),
        content: Type.String({ description: "Contenuto completo UTF-8" }),
      }),
      async execute(_id, params) {
        countCall();
        const { path, content } = params as { path: string; content: string };
        if (Buffer.byteLength(content, "utf8") > 2 * 1024 * 1024)
          throw new Error("file-too-large");
        const { repo, target, rel } = selectRepoForWrite(repos, path);
        await assertNoSymlinkAncestors(repo.realRoot, target);
        await mkdir(dirname(target), { recursive: true, mode: 0o775 });
        await chmod(dirname(target), 0o2775).catch(() => undefined);
        await assertNoSymlinkAncestors(repo.realRoot, target);
        await writeFile(target, content, { encoding: "utf8", mode: 0o664 });
        await chmod(target, 0o664).catch(() => undefined);
        return {
          content: [{ type: "text", text: `Scritto ${repo.alias}/${rel}` }],
          details: {},
        };
      },
    });

    tools.push({
      name: "edit",
      label: "Modifica file",
      description:
        "Sostituisce una porzione di testo esatta e univoca in un file del workspace.",
      parameters: Type.Object({
        path: Type.String({ description: "Percorso relativo al repository" }),
        oldText: Type.String({
          description: "Testo esatto da sostituire (deve apparire una volta)",
        }),
        newText: Type.String({ description: "Nuovo testo sostitutivo" }),
      }),
      async execute(_id, params) {
        countCall();
        const { path, oldText, newText } = params as {
          path: string;
          oldText: string;
          newText: string;
        };
        if (!oldText) throw new Error("query-invalid");
        const { repo, target, rel } = selectRepoForWrite(repos, path);
        await assertNoSymlinkAncestors(repo.realRoot, target);
        const existing = await readFile(target, "utf8");
        const first = existing.indexOf(oldText);
        if (first === -1) throw new Error("edit-target-not-found");
        if (existing.indexOf(oldText, first + oldText.length) !== -1)
          throw new Error("edit-target-not-unique");
        const updated =
          existing.slice(0, first) +
          newText +
          existing.slice(first + oldText.length);
        if (Buffer.byteLength(updated, "utf8") > 2 * 1024 * 1024)
          throw new Error("file-too-large");
        await writeFile(target, updated, { encoding: "utf8", mode: 0o664 });
        await chmod(target, 0o664).catch(() => undefined);
        return {
          content: [{ type: "text", text: `Modificato ${repo.alias}/${rel}` }],
          details: {},
        };
      },
    });
  }

  if (options.allowBash) {
    const commandTimeout = Math.min(
      Math.max(options.bashTimeoutMs ?? 180_000, 5_000),
      600_000,
    );
    tools.push({
      name: "bash",
      label: "Esegui comando",
      description:
        "Esegue un comando shell (build, test, lint, typecheck) nella directory del repository assegnato. I metadati Git sono gestiti esternamente da ForgIA.",
      parameters: Type.Object({
        command: Type.String({ description: "Comando da eseguire" }),
        repository: Type.Optional(
          Type.String({
            description:
              "Alias del repository (obbligatorio se il progetto ha più repository)",
          }),
        ),
        timeoutSeconds: Type.Optional(
          Type.Number({ minimum: 1, maximum: 600 }),
        ),
      }),
      async execute(_id, params, signal) {
        countCall();
        const { command, repository, timeoutSeconds } = params as {
          command: string;
          repository?: string;
          timeoutSeconds?: number;
        };
        if (!command.trim() || command.length > 16_000)
          throw new Error("query-invalid");
        let repo: ConfinedRepo | undefined;
        if (repository) {
          repo = repos.find(
            (candidate) =>
              candidate.alias === repository || candidate.name === repository,
          );
        } else if (repos.length === 1) {
          repo = repos[0];
        } else {
          throw new Error("repository-required");
        }
        if (!repo) throw new Error("path-not-allowed");
        const maxWait = timeoutSeconds
          ? Math.min(timeoutSeconds * 1000, commandTimeout)
          : commandTimeout;
        const result = await new Promise<{
          code: number | null;
          output: string;
          timedOut: boolean;
        }>((resolvePromise) => {
          // Keep bash in the worker's process group (detached: false) so killing -implWorkerPid on
          // cancel/timeout terminates bash and its build/test descendants atomically at the kernel level.
          // Prepend umask 0002 so newly created dirs/files remain group-writable for ForgIA (gid 1000).
          const child = spawn("bash", ["-lc", `umask 0002\n${command}`], {
            cwd: repo.realRoot,
            detached: false,
            stdio: ["ignore", "pipe", "pipe"],
            env: {
              PATH:
                process.env.PATH ||
                "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
              HOME: tmpdir(),
              TMPDIR: tmpdir(),
              LANG: "C.UTF-8",
              NO_COLOR: "1",
              CI: "1",
              GIT_TERMINAL_PROMPT: "0",
              GIT_CONFIG_NOSYSTEM: "1",
              GIT_CONFIG_GLOBAL: "/dev/null",
            },
          });
          const chunks: Buffer[] = [];
          let totalBytes = 0;
          let truncated = false;
          let timedOut = false;
          const maxBytes = 128 * 1024;
          const append = (chunk: Buffer) => {
            if (totalBytes >= maxBytes) {
              truncated = true;
              return;
            }
            const remaining = maxBytes - totalBytes;
            chunks.push(
              chunk.length > remaining ? chunk.subarray(0, remaining) : chunk,
            );
            totalBytes += Math.min(chunk.length, remaining);
            if (chunk.length > remaining) truncated = true;
          };
          const killTree = () => {
            killProcessTree(child.pid);
          };
          const timer = setTimeout(() => {
            timedOut = true;
            killTree();
          }, maxWait);
          const onAbort = () => killTree();
          signal?.addEventListener("abort", onAbort, { once: true });
          child.stdout.on("data", append);
          child.stderr.on("data", append);
          child.on("close", (code) => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            void normalizeWorkspaceModes(repo.realRoot).finally(() => {
              const raw = Buffer.concat(chunks).toString("utf8");
              resolvePromise({
                code,
                output: truncated ? `${raw}\n[output troncato]` : raw,
                timedOut,
              });
            });
          });
          child.on("error", () => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            resolvePromise({
              code: 1,
              output: "Impossibile avviare il comando.",
              timedOut: false,
            });
          });
        });
        const prefix = result.timedOut
          ? `[TIMEOUT dopo ${Math.round(maxWait / 1000)}s]`
          : `[exit ${result.code ?? -1}]`;
        return {
          content: [
            {
              type: "text",
              text: `${prefix}\n${result.output.slice(0, 32_000)}`,
            },
          ],
          details: {},
        };
      },
    });
  }

  return tools;
}
