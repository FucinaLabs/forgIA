import { spawn } from "node:child_process";
import { access, realpath } from "node:fs/promises";
import { isAbsolute, dirname, relative, resolve, sep } from "node:path";
import type { TSchema } from "typebox";
import {
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";

export interface RepoSpec {
  id: string;
  name: string;
  commit: string;
  path: string;
}

export interface ConfinedRepo {
  id: string;
  name: string;
  alias: string;
  commit: string;
  realRoot: string;
}

function makeAlias(name: string, used: Set<string>): string {
  const base =
    name
      .trim()
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "repo";
  let candidate = base;
  let counter = 2;
  while (used.has(candidate)) candidate = `${base}-${counter++}`;
  used.add(candidate);
  return candidate;
}

export async function resolveConfinedRepos(
  reposRoot: string,
  repositories: RepoSpec[],
): Promise<ConfinedRepo[]> {
  const baseRoot = await realpath(reposRoot);
  const used = new Set<string>();
  const resolved: ConfinedRepo[] = [];
  for (const repo of repositories) {
    const candidate = resolve(baseRoot, repo.path);
    if (candidate !== baseRoot && !candidate.startsWith(baseRoot + sep))
      throw new Error("path-not-allowed");
    const realRoot = await realpath(candidate);
    if (realRoot !== baseRoot && !realRoot.startsWith(baseRoot + sep))
      throw new Error("path-not-allowed");
    resolved.push({
      id: repo.id,
      name: repo.name,
      alias: makeAlias(repo.name, used),
      commit: repo.commit,
      realRoot,
    });
  }
  return resolved;
}

export async function resolveConfinedTarget(
  rawPath: string | undefined,
  repoRoot: string,
): Promise<string> {
  const cleaned = (rawPath ?? ".")
    .trim()
    .replace(/^@+/, "")
    .replace(/^(?:\.\/)+/, "");
  if (!cleaned || cleaned === ".") return repoRoot;
  if (
    cleaned.includes("\0") ||
    cleaned.startsWith("~") ||
    cleaned.includes("\\")
  )
    throw new Error("path-not-allowed");
  const candidate = isAbsolute(cleaned)
    ? resolve(cleaned)
    : resolve(repoRoot, cleaned);
  if (candidate !== repoRoot && !candidate.startsWith(repoRoot + sep))
    throw new Error("path-not-allowed");
  const rel = relative(repoRoot, candidate);
  if (
    rel.split(sep).some((part) => part === ".git" || part === "..") ||
    rel.startsWith("..")
  )
    throw new Error("path-not-allowed");
  const realTarget = await realpath(candidate);
  if (realTarget !== repoRoot && !realTarget.startsWith(repoRoot + sep))
    throw new Error("path-not-allowed");
  return realTarget;
}

function selectRepo(
  repos: ConfinedRepo[],
  rawPath: string | undefined,
): { repo: ConfinedRepo; subPath: string } | null {
  if (repos.length === 1) {
    return { repo: repos[0]!, subPath: rawPath ?? "." };
  }
  const cleaned = (rawPath ?? "")
    .trim()
    .replace(/^@+/, "")
    .replace(/^(?:\.\/)+/, "")
    .replace(/^\/+/, "");
  if (!cleaned || cleaned === ".") return null;
  for (const repo of repos) {
    if (cleaned === repo.alias || cleaned === repo.id)
      return { repo, subPath: "." };
    if (cleaned.startsWith(repo.alias + "/"))
      return { repo, subPath: cleaned.slice(repo.alias.length + 1) };
    if (cleaned.startsWith(repo.id + "/"))
      return { repo, subPath: cleaned.slice(repo.id.length + 1) };
  }
  throw new Error(
    `path-not-allowed: in un progetto multi-repository specifica il prefisso del repository (${repos.map((r) => r.alias).join(", ")}).`,
  );
}

function prefixLines(text: string, prefix: string) {
  if (!text || text.startsWith("No ")) return text;
  return text
    .split("\n")
    .map((line) => (line ? `${prefix}/${line}` : line))
    .join("\n");
}

function textResult(text: string) {
  return { content: [{ type: "text" as const, text }], details: {} };
}

function createSearchTool<P extends TSchema, D>(
  nativeTool: ToolDefinition<P, D>,
  emptyPrefix: string,
  repos: ConfinedRepo[],
  consulted: Set<string>,
  countCall: () => void,
): ToolDefinition {
  return {
    name: nativeTool.name,
    label: nativeTool.label,
    description: nativeTool.description,
    promptSnippet: nativeTool.promptSnippet,
    promptGuidelines: nativeTool.promptGuidelines,
    parameters: nativeTool.parameters,
    execute: async (id, params, signal, onUpdate, ctx) => {
      countCall();
      const input = (params ?? {}) as { path?: string };
      const selected = selectRepo(repos, input.path);
      if (selected) {
        const target = await resolveConfinedTarget(
          selected.subPath,
          selected.repo.realRoot,
        );
        consulted.add(selected.repo.id);
        return nativeTool.execute(
          id,
          { ...(params as Record<string, unknown>), path: target } as never,
          signal,
          onUpdate as never,
          { ...ctx, cwd: selected.repo.realRoot },
        );
      }
      const outputs: string[] = [];
      for (const repo of repos) {
        consulted.add(repo.id);
        const res = await nativeTool.execute(
          id,
          {
            ...(params as Record<string, unknown>),
            path: repo.realRoot,
          } as never,
          signal,
          onUpdate as never,
          { ...ctx, cwd: repo.realRoot },
        );
        const text =
          res.content.find((c) => c.type === "text")?.text?.trim() || "";
        if (text && !text.startsWith(emptyPrefix))
          outputs.push(prefixLines(text, repo.alias));
      }
      return textResult(outputs.length ? outputs.join("\n") : emptyPrefix);
    },
  };
}

export function createConfinedRepoTools(
  repos: ConfinedRepo[],
  consulted: Set<string>,
  maxToolCalls: number,
): ToolDefinition[] {
  let calls = 0;
  const countCall = () => {
    if (maxToolCalls > 0 && ++calls > maxToolCalls)
      throw new Error("tool-limit");
  };
  const single = repos.length === 1 ? repos[0]! : undefined;
  const fallbackCwd = single ? single.realRoot : dirname(repos[0]!.realRoot);
  const nativeRead = createReadToolDefinition(fallbackCwd);
  const nativeLs = createLsToolDefinition(fallbackCwd);
  const nativeFind = createFindToolDefinition(fallbackCwd, {
    operations: {
      exists: async (targetPath) => {
        try {
          await access(targetPath);
          return true;
        } catch {
          return false;
        }
      },
      glob: async (pattern, cwd, options) => {
        const cleaned = pattern.replace(/^(?:\.\/)+/, "") || "*";
        const globFlag =
          cleaned === cleaned.toLowerCase() ? "--iglob" : "--glob";
        const args = [
          "--no-config",
          "--files",
          "--hidden",
          "--glob",
          "!.git/**",
          "--glob",
          "!node_modules/**",
          globFlag,
          cleaned,
          ".",
        ];
        return await new Promise<string[]>((res, rej) => {
          const child = spawn("rg", args, {
            cwd,
            stdio: ["ignore", "pipe", "pipe"],
          });
          let stdout = "";
          let stderr = "";
          const matches: string[] = [];
          const limit = options.limit ?? 1000;
          child.stdout.on("data", (chunk: Buffer) => {
            stdout += chunk.toString("utf8");
            let idx = stdout.indexOf("\n");
            while (idx !== -1) {
              const line = stdout.slice(0, idx).replace(/\r$/, "").trim();
              stdout = stdout.slice(idx + 1);
              if (line) {
                matches.push(resolve(cwd, line.replace(/^\.\//, "")));
                if (matches.length >= limit) {
                  child.kill();
                  return;
                }
              }
              idx = stdout.indexOf("\n");
            }
          });
          child.stderr.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
          });
          child.on("error", (err) => rej(err));
          child.on("close", (code) => {
            const tail = stdout.trim();
            if (tail && matches.length < limit)
              matches.push(resolve(cwd, tail.replace(/^\.\//, "")));
            if (code !== 0 && code !== 1 && matches.length === 0) {
              rej(new Error(stderr.trim() || `rg exited with code ${code}`));
              return;
            }
            res(matches);
          });
        });
      },
    },
  });
  const nativeGrep = createGrepToolDefinition(fallbackCwd);

  const readTool: ToolDefinition = {
    name: nativeRead.name,
    label: nativeRead.label,
    description: nativeRead.description,
    promptSnippet: nativeRead.promptSnippet,
    promptGuidelines: nativeRead.promptGuidelines,
    parameters: nativeRead.parameters,
    execute: async (id, params, signal, onUpdate, ctx) => {
      countCall();
      const input = params as { path: string; offset?: number; limit?: number };
      const selected = selectRepo(repos, input.path);
      if (!selected)
        throw new Error(
          `Specifica un file dentro uno dei repository: ${repos.map((r) => r.alias).join(", ")}`,
        );
      const target = await resolveConfinedTarget(
        selected.subPath,
        selected.repo.realRoot,
      );
      consulted.add(selected.repo.id);
      return nativeRead.execute(
        id,
        { ...input, path: target },
        signal,
        onUpdate,
        { ...ctx, cwd: selected.repo.realRoot },
      );
    },
  };

  const lsTool: ToolDefinition = {
    name: nativeLs.name,
    label: nativeLs.label,
    description: nativeLs.description,
    promptSnippet: nativeLs.promptSnippet,
    promptGuidelines: nativeLs.promptGuidelines,
    parameters: nativeLs.parameters,
    execute: async (id, params, signal, onUpdate, ctx) => {
      countCall();
      const input = (params ?? {}) as { path?: string; limit?: number };
      const selected = selectRepo(repos, input.path);
      if (!selected) {
        return textResult(repos.map((r) => `${r.alias}/`).join("\n"));
      }
      const target = await resolveConfinedTarget(
        selected.subPath,
        selected.repo.realRoot,
      );
      consulted.add(selected.repo.id);
      return nativeLs.execute(
        id,
        { ...input, path: target },
        signal,
        onUpdate,
        { ...ctx, cwd: selected.repo.realRoot },
      );
    },
  };

  const findTool = createSearchTool(
    nativeFind,
    "No files found matching pattern",
    repos,
    consulted,
    countCall,
  );
  const grepTool = createSearchTool(
    nativeGrep,
    "No matches found",
    repos,
    consulted,
    countCall,
  );

  return [readTool, grepTool, findTool, lsTool];
}
