import { createHash } from "node:crypto";
import { isUtf8 } from "node:buffer";
import { createAiExclusionMatcher } from "../../../shared/ai-exclusions";
import type { ImplementationDiffStats } from "../../../shared/schemas/implementations";

export function diffDigest(text: string) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function fields(data: Buffer) {
  if (!isUtf8(data)) throw new Error("review-path-invalid");
  const parts = data.toString("utf8").split("\0");
  if (parts.pop() !== "") throw new Error("review-output-incomplete");
  return parts;
}

// No rename detection: check both the removal and the addition against the policy.
export function reviewedPaths(raw: Buffer, rules: readonly string[]) {
  const excluded = createAiExclusionMatcher(rules);
  const paths = new Map<
    string,
    ImplementationDiffStats["files"][number]["status"]
  >();
  const entries = fields(raw);
  for (let i = 0; i < entries.length; i += 2) {
    const [oldMode, newMode, , , code] = entries[i]!.slice(1).split(" ");
    const path = entries[i + 1];
    if (!path || !code || !oldMode || !newMode)
      throw new Error("review-output-incomplete");
    if (excluded(path)) throw new Error("review-path-excluded");
    if (
      ![oldMode, newMode].every((mode) => /^(000000|100644|100755)$/.test(mode))
    ) {
      throw new Error("review-unsupported-mode");
    }
    paths.set(
      path,
      code === "A" ? "added" : code === "D" ? "deleted" : "modified",
    );
  }
  return paths;
}

export function reviewStats(
  numstat: Buffer,
  paths: ReturnType<typeof reviewedPaths>,
) {
  const files: ImplementationDiffStats["files"] = [];
  let insertions = 0;
  let deletions = 0;
  let binary = false;
  const entries = fields(numstat);
  if (entries.length !== paths.size)
    throw new Error("review-output-incomplete");
  for (const entry of entries) {
    const [added, removed, ...name] = entry.split("\t");
    const path = name.join("\t");
    const status = paths.get(path);
    if (!status || !added || !removed)
      throw new Error("review-output-incomplete");
    if (added === "-" || removed === "-") binary = true;
    const ins = added === "-" ? 0 : Number(added);
    const del = removed === "-" ? 0 : Number(removed);
    if (!Number.isSafeInteger(ins) || !Number.isSafeInteger(del))
      throw new Error("review-output-invalid");
    insertions += ins;
    deletions += del;
    // Only the side panel is bounded by item count. The patch covers the full tree.
    if (files.length < 500)
      files.push({
        path: path.slice(0, 1024),
        status,
        insertions: ins,
        deletions: del,
      });
  }
  return { binary, files, filesChanged: entries.length, insertions, deletions };
}
