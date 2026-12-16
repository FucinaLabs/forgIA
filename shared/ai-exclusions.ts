// Deliberately small, deny-only glob language: *, ?, and ** as an entire path
// segment. Dynamic programming avoids unbounded regular-expression backtracking.
function segmentMatches(pattern: string, value: string): boolean {
  const characters = Array.from(value);
  let current = new Uint8Array(characters.length + 1);
  current[0] = 1;
  for (const token of pattern) {
    const next = new Uint8Array(characters.length + 1);
    if (token === "*") next[0] = current[0]!;
    for (let index = 1; index <= characters.length; index++) {
      next[index] =
        token === "*"
          ? current[index] || next[index - 1]
            ? 1
            : 0
          : current[index - 1] &&
              (token === "?" || token === characters[index - 1])
            ? 1
            : 0;
    }
    current = next;
  }
  return current[characters.length] === 1;
}
function pathMatches(pattern: string[], parts: string[]): boolean {
  let current = new Uint8Array(parts.length + 1);
  current[0] = 1;
  for (const segment of pattern) {
    const next = new Uint8Array(parts.length + 1);
    if (segment === "**") next[0] = current[0]!;
    for (let index = 1; index <= parts.length; index++) {
      next[index] =
        segment === "**"
          ? current[index] || next[index - 1]
            ? 1
            : 0
          : current[index - 1] && segmentMatches(segment, parts[index - 1]!)
            ? 1
            : 0;
    }
    current = next;
  }
  return current[parts.length] === 1;
}
function compileRules(rules: readonly string[]) {
  return rules.map((raw) => ({
    raw,
    directory: raw.endsWith("/"),
    rooted: raw.startsWith("/") || raw.replace(/\/$/, "").includes("/"),
    parts: raw.replace(/^\/|\/$/g, "").split("/"),
  }));
}
function ruleMatches(
  rule: ReturnType<typeof compileRules>[number],
  parts: string[],
  directory: boolean,
): boolean {
  return parts.some((part, index) => {
    if (rule.directory && index === parts.length - 1 && !directory)
      return false;
    return rule.rooted
      ? pathMatches(rule.parts, parts.slice(0, index + 1))
      : segmentMatches(rule.parts[0]!, part);
  });
}
export function createAiExclusionMatcher(rules: readonly string[]) {
  const compiled = compileRules(rules);
  return (path: string, directory = false): boolean => {
    const parts = path.split("/").filter(Boolean);
    return compiled.some((rule) => ruleMatches(rule, parts, directory));
  };
}
export function findMatchingAiExclusion(
  rules: readonly string[],
  path: string,
  directory = false,
): string | null {
  const parts = path.split("/").filter(Boolean);
  if (!parts.length) return null;
  for (const rule of compileRules(rules)) {
    if (ruleMatches(rule, parts, directory)) return rule.raw;
  }
  return null;
}
