import { readFileSync, writeFileSync, readdirSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import coverage from "istanbul-lib-coverage";
import report from "istanbul-lib-report";
import reports from "istanbul-reports";

// A process may be sampled more than once (restart, scale down, navigation).
// Keep the union of hits, not a sum of overlapping execution counts.
function union(target, sample) {
  for (const key of Object.keys(target)) {
    if (Array.isArray(target[key])) union(target[key], sample[key]);
    else if (Number.isSafeInteger(sample[key]))
      target[key] ||= Number(sample[key] > 0);
    else throw new Error("Invalid coverage counter");
  }
}

export function writeReports(baseline, raw, dir) {
  const snapshots = readdirSync(raw);
  if (!snapshots.some((name) => name.startsWith("browser-")))
    throw new Error("Missing browser coverage");
  let receivedStep = false;
  for (const name of snapshots) {
    for (const line of readFileSync(join(raw, name), "utf8")
      .trim()
      .split("\n")) {
      for (const [file, counts] of Object.entries(JSON.parse(line))) {
        if (
          file === "runtime/impl-worker.ts" &&
          name.startsWith("impl-worker-")
        )
          receivedStep = true;
        if (!Object.hasOwn(baseline, file))
          throw new Error("Unexpected coverage file");
        for (const kind of ["s", "f", "b"])
          union(baseline[file][kind], counts[kind]);
      }
    }
  }
  if (baseline["runtime/impl-worker.ts"] && !receivedStep)
    throw new Error("Missing isolated worker coverage");
  mkdirSync(dir, { recursive: true });
  const map = coverage.createCoverageMap(baseline);
  const summary = {};
  const table = [
    "## Code coverage",
    "",
    "| Scope | Lines | Functions | Branches |",
    "|---|---:|---:|---:|",
  ];
  for (const [scope, root] of Object.entries({
    frontend: "app/",
    backend: "server/",
    runtime: "runtime/",
    shared: "shared/",
    runner: "runner/",
    gateway: "gateway/",
  })) {
    const part = coverage.createCoverageMap({});
    for (const file of map.files())
      if (file.startsWith(root))
        part.addFileCoverage(map.fileCoverageFor(file));
    const metrics = part.getCoverageSummary().toJSON();
    summary[scope] = metrics;
    const row = ["lines", "functions", "branches"].map((key) => {
      const { pct, covered, total } = metrics[key];
      return total ? pct + "% (" + covered + "/" + total + ")" : "—";
    });
    table.push("| " + scope + " | " + row.join(" | ") + " |");
  }
  const context = report.createContext({ dir, coverageMap: map });
  for (const name of ["json-summary", "lcovonly", "html"])
    reports.create(name).execute(context);
  table.push(
    "",
    "TypeScript and Vue scripts, including SSR. Templates, CSS, SQL, fixtures and native code are excluded. Includes completed isolated implementation steps.",
  );
  const markdown = table.join("\n") + "\n";
  writeFileSync(join(dir, "summary.md"), markdown);
  writeFileSync(
    join(dir, "scopes.json"),
    JSON.stringify(summary, null, 2) + "\n",
  );
  return markdown;
}
