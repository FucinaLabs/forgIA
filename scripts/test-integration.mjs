import { collectContainers } from "./instrumentation/containers.mjs";
import { mkdirSync, chmodSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
function command(executable, args, env = process.env) {
  const result = spawnSync(executable, args, { stdio: "inherit", env });
  if (result.error || result.status !== 0)
    throw new Error(`${executable}: esecuzione fallita (${result.status})`);
}
const runtimeToken = "decafbaddecafbaddecafbaddecafbaddecafbad";
function setup() {
  mkdirSync(".data/git-test", { recursive: true });
  writeFileSync(".data/git-test/pi-runtime-token", runtimeToken, {
    mode: 0o644,
  });
  const certificate = spawnSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=git-fixture",
      "-addext",
      "subjectAltName=DNS:git-fixture,DNS:smtp",
      "-keyout",
      ".data/git-test/key.pem",
      "-out",
      ".data/git-test/ca.pem",
    ],
    { stdio: "ignore" },
  );
  if (certificate.status !== 0)
    throw new Error("Generazione certificato Git di test fallita");
  chmodSync(".data/git-test/key.pem", 0o644);
}
async function suite(name) {
  const project = `forgia-identity-test-${randomUUID()}`;
  const overlay = name !== "resources" && name !== "integrations";
  const compose = [
    "compose",
    "--env-file",
    "/dev/null",
    "--project-directory",
    ".",
    "-p",
    project,
    "-f",
    "tests/compose/integration.yaml",
    ...(overlay
      ? ["-f", `tests/compose/${name === "account" ? "access" : name}.yaml`]
      : []),
    ...(name === "gateway" && process.env.FORGIA_TEST_EDGE === "1"
      ? ["-f", "tests/compose/gateway-edge.yaml"]
      : []),
  ];
  try {
    command("docker", [
      ...compose,
      "up",
      "--build",
      "-d",
      "--wait",
      "--wait-timeout",
      "90",
    ]);
    command(
      "node",
      ["--import", "tsx", "--test", `tests/integration/${name}.test.ts`],
      {
        ...process.env,
        FORGIA_TEST_PROJECT: project,
        FORGIA_TEST_URL: `http://127.0.0.1:${process.env.FORGIA_TEST_PORT || 4317}`,
        FORGIA_TEST_DATABASE_URL: `postgresql://forgia:integration-only@127.0.0.1:${process.env.FORGIA_TEST_DB_PORT || 4318}/forgia_test`,
      },
    );
    await collectContainers(
      compose,
      name === "implementations"
        ? ["forgia", "impl-coordinator", "impl-worker"]
        : name === "interviews"
          ? ["forgia", "observer", "pi-coordinator", "ai-worker"]
          : name === "identity"
            ? ["forgia", "successor"]
            : ["forgia"],
    );
  } finally {
    command("docker", [
      ...compose,
      ...(name === "identity" ? ["--profile", "failover"] : []),
      "down",
      "--volumes",
      "--remove-orphans",
    ]);
  }
}
setup();
const focus = [
  "implementations",
  "interviews",
  "access",
  "account",
  "gateway",
  "resources",
  "integrations",
].find((name) => process.argv.includes("--" + name));
if (!focus) await suite("identity");
if (!focus || focus === "resources") await suite("resources");
if (!focus || focus === "integrations") await suite("integrations");
// The inherited production service definitions require substitution before
// Compose applies the isolated overrides. Never reuse installation secrets.
Object.assign(process.env, {
  FORGIA_PI_TOKEN: runtimeToken,
  FORGIA_PI_TOKEN_PREVIOUS: "",
  FORGIA_SESSION_PREVIOUS_KEYS: "",
  FORGIA_SESSION_ENCRYPTION_KEY:
    "integration-only-auth-secret-32-characters-minimum",
  FORGIA_AI_WORKERS: "2",
  FORGIA_IMPL_WORKERS: "1",
  BETTER_AUTH_SECRET: "integration-only-auth-secret-32-characters-minimum",
  FORGIA_BOOTSTRAP_TOKEN: "integration-only-bootstrap-token-32-characters",
  FORGIA_DB_APP_PASSWORD: "fixture-app-credential-32-bytes-long",
  FORGIA_DB_MIGRATOR_PASSWORD: "fixture-migrator-credential-32-bytes-long",
  FORGIA_DB_SCHEDULER_PASSWORD: "fixture-scheduler-credential-32-bytes-long",
  FORGIA_DB_PASSWORD: "integration-only",
});
if (!focus || focus === "implementations") await suite("implementations");
if (!focus || focus === "interviews") await suite("interviews");
if (!focus || focus === "access") await suite("access");
if (!focus || focus === "account") await suite("account");
if (!focus || focus === "gateway") await suite("gateway");
