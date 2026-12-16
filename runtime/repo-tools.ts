import { access, lstat, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, dirname, relative, resolve, sep } from "node:path";
import type { TSchema } from "typebox";
import { createAiExclusionMatcher } from "../shared/ai-exclusions.ts";
import { DEFAULT_AI_EXCLUSIONS } from "../shared/schemas/ai-exclusions.ts";
import {
  allowedRepositoryFiles,
  grepAuthorizedFiles,
  matchesSearchGlob,
} from "./repo-search.ts";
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
  rules?: string[];
}

export interface ConfinedRepo {
  id: string;
  name: string;
  alias: string;
  commit: string;
  realRoot: string;
  rules: readonly string[];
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
      rules: repo.rules ?? DEFAULT_AI_EXCLUSIONS,
    });
  }
  return resolved;
}

export async function resolveConfinedTarget(
  rawPath: string | undefined,
  repoRoot: string,
  rules: readonly string[] = [],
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
  const excluded = createAiExclusionMatcher(rules);
  const entry = await lstat(candidate);
  if (
    entry.isSymbolicLink() ||
    (!entry.isFile() && !entry.isDirectory()) ||
    excluded(rel, entry.isDirectory())
  )
    throw new Error("path-not-allowed");
  const realTarget = await realpath(candidate);
  if (realTarget !== repoRoot && !realTarget.startsWith(repoRoot + sep))
    throw new Error("path-not-allowed");
  if (excluded(relative(repoRoot, realTarget), entry.isDirectory()))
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

async function authorizedTarget(repo: ConfinedRepo, path: string | undefined) {
  return resolveConfinedTarget(path, repo.realRoot, repo.rules);
}
function toolMetadata<P extends TSchema, D>(tool: ToolDefinition<P, D>) {
  return {
    name: tool.name,
    label: tool.label,
    description: tool.description,
    promptSnippet: tool.promptSnippet,
    promptGuidelines: tool.promptGuidelines,
    parameters: tool.parameters,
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
  const fallbackCwd =
    repos.length === 1 ? repos[0]!.realRoot : dirname(repos[0]!.realRoot);
  const nativeRead = createReadToolDefinition(fallbackCwd);
  const nativeLs = createLsToolDefinition(fallbackCwd);
  const nativeFind = createFindToolDefinition(fallbackCwd);
  const nativeGrep = createGrepToolDefinition(fallbackCwd);
  const fileCache = new Map<string, string[]>();
  let cachedFiles = 0;
  async function filesFor(
    repo: ConfinedRepo,
    target: string,
    signal?: AbortSignal,
  ) {
    if (!(await stat(target)).isDirectory()) return [target];
    const cached = fileCache.get(target);
    if (cached) return cached;
    const files = await allowedRepositoryFiles(repo, target, signal);
    const ready = fileCache.get(target);
    if (ready) return ready;
    while (
      (cachedFiles + files.length > 100000 || fileCache.size >= 20) &&
      fileCache.size
    ) {
      const oldest = fileCache.keys().next().value!;
      cachedFiles -= fileCache.get(oldest)!.length;
      fileCache.delete(oldest);
    }
    fileCache.set(target, files);
    cachedFiles += files.length;
    return files;
  }
  const readTool: ToolDefinition = {
    ...toolMetadata(nativeRead),
    execute: async (id, params, signal, onUpdate, ctx) => {
      countCall();
      const input = params as { path: string; offset?: number; limit?: number };
      const selected = selectRepo(repos, input.path);
      if (!selected) throw new Error("path-not-allowed");
      const target = await authorizedTarget(selected.repo, selected.subPath);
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
    ...toolMetadata(nativeLs),
    execute: async (id, params, signal, onUpdate, ctx) => {
      countCall();
      const input = (params ?? {}) as { path?: string; limit?: number };
      const selected = selectRepo(repos, input.path);
      if (!selected)
        return textResult(repos.map((r) => `${r.alias}/`).join("\n"));
      const { repo } = selected;
      const target = await authorizedTarget(repo, selected.subPath);
      const excluded = createAiExclusionMatcher(repo.rules);
      const tool = createLsToolDefinition(repo.realRoot, {
        operations: {
          exists: async (path) => {
            try {
              await access(path);
              return true;
            } catch {
              return false;
            }
          },
          stat,
          readdir: async (path) =>
            (await readdir(path, { withFileTypes: true }))
              .filter(
                (entry) =>
                  !entry.isSymbolicLink() &&
                  entry.name !== ".git" &&
                  !excluded(
                    relative(repo.realRoot, resolve(path, entry.name)),
                    entry.isDirectory(),
                  ),
              )
              .map((entry) => entry.name),
        },
      });
      consulted.add(repo.id);
      return tool.execute(id, { ...input, path: target }, signal, onUpdate, {
        ...ctx,
        cwd: repo.realRoot,
      });
    },
  };
  const search = (kind: "find" | "grep"): ToolDefinition => ({
    ...(kind === "find" ? toolMetadata(nativeFind) : toolMetadata(nativeGrep)),
    description:
      kind === "find"
        ? "Find permitted repository files by glob pattern. AI exclusions are enforced."
        : "Search permitted repository file contents. AI exclusions are enforced; results include file paths and line numbers.",
    promptSnippet:
      kind === "find"
        ? "Find permitted repository files"
        : "Search permitted repository contents",
    execute: async (_id, params, signal) => {
      countCall();
      const input = params as {
        path?: string;
        pattern: string;
        glob?: string;
        limit?: number;
        ignoreCase?: boolean;
        literal?: boolean;
        context?: number;
      };
      const selected = selectRepo(repos, input.path);
      const scopes = selected
        ? [selected]
        : repos.map((repo) => ({ repo, subPath: "." }));
      const outputs: string[] = [];
      for (const { repo, subPath } of scopes) {
        const target = await authorizedTarget(repo, subPath);
        const files = await filesFor(repo, target, signal);
        consulted.add(repo.id);
        const output =
          kind === "grep"
            ? await grepAuthorizedFiles(
                repo,
                files,
                input,
                signal,
                (await stat(target)).isDirectory() ? target : dirname(target),
              )
            : files
                .filter((path) =>
                  matchesSearchGlob(
                    relative(target, path) || relative(repo.realRoot, path),
                    input.pattern,
                    input.pattern === input.pattern.toLowerCase(),
                  ),
                )
                .slice(0, Math.min(1000, Math.max(1, input.limit ?? 1000)))
                .map((path) => relative(repo.realRoot, path))
                .join("\n");
        if (output && output !== "No matches found")
          outputs.push(selected ? output : prefixLines(output, repo.alias));
        if (outputs.join("\n").length > 50000) break;
      }
      return textResult(
        outputs.length
          ? outputs.join("\n").slice(0, 50000)
          : kind === "grep"
            ? "No matches found"
            : "No files found matching pattern",
      );
    },
  });
  return [readTool, search("grep"), search("find"), lsTool];
}
