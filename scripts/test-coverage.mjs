import {
  appendFileSync,
  cpSync,
  mkdtempSync,
  symlinkSync,
  rmSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { instrumentTree } from "./instrumentation/instrument.mjs";
import { writeReports } from "./instrumentation/report.mjs";

const stage = mkdtempSync(join(tmpdir(), "forgia-coverage-"));
const raw = join(stage, ".data/counters");
const snapshot = new URL("./instrumentation/snapshot.mjs", import.meta.url);
function run(args, host = false) {
  const env = { ...process.env, FORGIA_COVERAGE_DIR: raw };
  if (host)
    env.NODE_OPTIONS = (
      (env.NODE_OPTIONS || "") +
      " --import=" +
      snapshot.href
    ).trim();
  execFileSync("npm", args, { cwd: stage, env, stdio: "inherit" });
}

try {
  // Never rewrite the checkout, its Nuxt output or an installation's config.
  for (const path of [
    "app",
    "server",
    "shared",
    "public",
    "runtime",
    "scripts",
    "skills",
    "tests",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "nuxt.config.ts",
    ".nvmrc",
    ".dockerignore",
    "Dockerfile",
    "compose.yaml",
  ]) {
    cpSync(path, join(stage, path), {
      recursive: true,
      filter: (src) => src !== "runtime/node_modules",
    });
  }
  for (const path of ["node_modules", "runtime/node_modules"])
    symlinkSync(resolve(path), join(stage, path), "dir");
  mkdirSync(raw, { recursive: true });
  const baseline = instrumentTree(stage);
  run(["run", "test:unit"], true);
  run(["--prefix", "runtime", "test"], true);

  const collector = readFileSync(snapshot, "utf8");
  writeFileSync(
    join(stage, "server/plugins/coverage.ts"),
    collector + "\nexport default defineNitroPlugin(() => {});\n",
  );
  // The isolated implementation step has no write access to the parent tmpfs.
  // Its script remains in the denominator without exporting child counters.
  for (const entry of [
    "coordinator",
    "worker-server",
    "worker",
    "impl-coordinator",
    "impl-worker-server",
  ]) {
    const file = join(stage, "runtime", entry + ".ts");
    writeFileSync(file, collector + "\n" + readFileSync(file, "utf8"));
  }
  run(["run", "test:integration"], true);
  run(["run", "test:pool"]);
  const markdown = writeReports(baseline, raw, resolve("coverage"));
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
  console.log(markdown);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
