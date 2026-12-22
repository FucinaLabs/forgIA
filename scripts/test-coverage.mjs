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
    "runner",
    "gateway",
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
  // The reaper passes fd 3 to the isolated agent. No mount, environment
  // variable or access to the supervisor's tmpfs is granted to the step.
  const layout = {};
  for (const [name, { s, f, b }] of Object.entries(baseline))
    if (/^(runtime|shared)\//.test(name)) layout[name] = { s, f, b };
  const bridge = readFileSync(
    new URL("./instrumentation/steps.mjs", import.meta.url),
    "utf8",
  );
  writeFileSync(
    join(stage, "runtime/coverage-step.ts"),
    bridge +
      "\nexport const {spawn,collectStep} = stepChannel(" +
      JSON.stringify(layout) +
      ");\n",
  );
  const agent = join(stage, "runtime/impl-worker.ts");
  writeFileSync(
    agent,
    'import {collectStep} from "./coverage-step.ts";\ncollectStep();\n' +
      readFileSync(agent, "utf8"),
  );
  for (const entry of [
    "coordinator",
    "worker-server",
    "worker",
    "impl-coordinator",
    "impl-worker-server",
  ]) {
    const file = join(stage, "runtime", entry + ".ts");
    let source = readFileSync(file, "utf8");
    if (entry === "impl-worker-server") {
      const patched = source.replace(
        'from "node:child_process"',
        'from "./coverage-step.ts"',
      );
      if (patched === source) throw Error("Missing step launcher");
      source = patched;
    }
    writeFileSync(file, collector + "\n" + source);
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
