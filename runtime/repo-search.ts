import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { opendir, lstat, realpath } from "node:fs/promises";
import { join, relative, matchesGlob, sep } from "node:path";
import { createAiExclusionMatcher } from "../shared/ai-exclusions.ts";

export interface SearchRepository {
  realRoot: string;
  rules: readonly string[];
}
const MAX_FILES = 100000;
const MAX_OUTPUT = 50 * 1024;

export async function allowedRepositoryFiles(
  repo: SearchRepository,
  target: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const excluded = createAiExclusionMatcher(repo.rules);
  const files: string[] = [];
  const pending = [target];
  let visited = 0;
  while (pending.length) {
    signal?.throwIfAborted();
    const directory = pending.pop()!;
    for await (const entry of await opendir(directory)) {
      signal?.throwIfAborted();
      if (++visited > MAX_FILES) throw new Error("repository-search-limit");
      const path = join(directory, entry.name);
      const rel = relative(repo.realRoot, path).split("\\").join("/");
      if (
        entry.isSymbolicLink() ||
        rel.split("/").includes(".git") ||
        excluded(rel, entry.isDirectory())
      )
        continue;
      if (entry.isDirectory()) pending.push(path);
      else if (entry.isFile()) files.push(path);
    }
  }
  return files;
}

export function matchesSearchGlob(
  path: string,
  pattern: string,
  insensitive = false,
): boolean {
  const normalized = pattern.replace(/^(?:\.\/)+/, "").replace(/^\/+/, "");
  const glob = normalized.includes("/") ? normalized : `**/${normalized}`;
  // Node's matcher hides dot-prefixed segments by default. A literal prefix
  // on both sides preserves literal dots while allowing wildcards to find
  // permitted hidden files, as the previous ripgrep --hidden search did.
  const encode = (value: string, isPattern: boolean) =>
    value
      .split("/")
      .map((part) => (isPattern && part === "**" ? part : `\uE000${part}`))
      .join("/");
  return matchesGlob(
    encode(insensitive ? path.toLowerCase() : path, false),
    encode(insensitive ? glob.toLowerCase() : glob, true),
  );
}

interface GrepInput {
  pattern: string;
  glob?: string;
  ignoreCase?: boolean;
  literal?: boolean;
  context?: number;
  limit?: number;
}
interface RgLine {
  type: string;
  data?: {
    path?: { text?: string; bytes?: string };
    lines?: { text?: string; bytes?: string };
    line_number?: number;
  };
}
function decodeText(
  value: { text?: string; bytes?: string } | undefined,
): string {
  return (
    value?.text ??
    (value?.bytes ? Buffer.from(value.bytes, "base64").toString("utf8") : "")
  );
}
async function grepBatch(
  repo: SearchRepository,
  paths: string[],
  input: GrepInput,
  signal: AbortSignal | undefined,
  emit: (line: string) => boolean,
): Promise<void> {
  const excluded = createAiExclusionMatcher(repo.rules);
  for (const path of paths) {
    signal?.throwIfAborted();
    const info = await lstat(path);
    const actual = await realpath(path);
    if (
      !info.isFile() ||
      !actual.startsWith(repo.realRoot + sep) ||
      excluded(relative(repo.realRoot, actual))
    )
      throw new Error("path-not-allowed");
  }
  const args = [
    "--no-config",
    "--json",
    "--no-ignore",
    "--hidden",
    "--no-messages",
    "--max-columns",
    "500",
    "--max-columns-preview",
    "--max-count",
    String(Math.min(1000, Math.max(1, input.limit ?? 100))),
  ];
  if (input.ignoreCase) args.push("--ignore-case");
  if (input.literal) args.push("--fixed-strings");
  if (input.context)
    args.push(
      "--context",
      String(Math.min(20, Math.max(0, Math.floor(input.context)))),
    );
  args.push("--", input.pattern, ...paths);
  await new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted();
    const child = spawn("rg", args, {
      cwd: repo.realRoot,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let buffer = "";
    const decoder = new StringDecoder("utf8");
    let stopped = false;
    const stop = () => {
      stopped = true;
      child.kill("SIGKILL");
    };
    signal?.addEventListener("abort", stop, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      if (stopped) return;
      buffer += decoder.write(chunk);
      if (buffer.length > 1024 * 1024) {
        stop();
        reject(new Error("repository-search-limit"));
        return;
      }
      let end = buffer.indexOf("\n");
      while (end !== -1) {
        const raw = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        let entry: RgLine;
        try {
          entry = JSON.parse(raw) as RgLine;
        } catch {
          stop();
          reject(new Error("repository-search-failed"));
          return;
        }
        if (entry.type === "match" || entry.type === "context") {
          const path = decodeText(entry.data?.path);
          // ripgrep only receives the authorized file list, never a directory.
          if (!paths.includes(path)) {
            stop();
            reject(new Error("path-not-allowed"));
            return;
          }
          const line = JSON.stringify({
            path: relative(repo.realRoot, path),
            line: entry.data?.line_number,
            text: decodeText(entry.data?.lines).trimEnd().slice(0, 1000),
          });
          if (!emit(line)) {
            stop();
            return;
          }
        }
        end = buffer.indexOf("\n");
      }
    });
    child.on("error", reject);
    child.on("close", (code) => {
      signal?.removeEventListener("abort", stop);
      if (signal?.aborted) reject(new Error("aborted"));
      else if (!stopped && code !== 0 && code !== 1)
        reject(new Error("repository-search-failed"));
      else resolve();
    });
  });
}
export async function grepAuthorizedFiles(
  repo: SearchRepository,
  files: string[],
  input: GrepInput,
  signal?: AbortSignal,
  searchRoot = repo.realRoot,
): Promise<string> {
  if (input.pattern.length > 2000) throw new Error("repository-search-limit");
  const paths = input.glob
    ? files.filter((path) =>
        matchesSearchGlob(relative(searchRoot, path), input.glob!),
      )
    : files;
  const lines: string[] = [];
  const limit = Math.min(1000, Math.max(1, Math.floor(input.limit ?? 100)));
  let bytes = 0;
  let saturated = false;
  const emit = (line: string) => {
    const size = Buffer.byteLength(line) + 1;
    if (lines.length >= limit || bytes + size > MAX_OUTPUT) {
      saturated = true;
      return false;
    }
    lines.push(line);
    bytes += size;
    saturated = lines.length >= limit;
    return !saturated;
  };
  for (let index = 0; index < paths.length && !saturated; index += 128) {
    await grepBatch(repo, paths.slice(index, index + 128), input, signal, emit);
  }
  return lines.length ? lines.join("\n") : "No matches found";
}
