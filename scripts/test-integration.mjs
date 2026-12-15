import { mkdirSync, chmodSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const compose = [
  "compose",
  "--project-directory",
  ".",
  "-p",
  "forgia-identity-test",
  "-f",
  "tests/compose/integration.yaml",
];
function command(executable, args, env = process.env) {
  const result = spawnSync(executable, args, { stdio: "inherit", env });
  if (result.error || result.status !== 0)
    throw new Error(`${executable}: esecuzione fallita (${result.status})`);
}
try {
  mkdirSync(".data/git-test", { recursive: true });
  rmSync(".data/git-test-repos", { recursive: true, force: true });
  mkdirSync(".data/git-test-repos", { recursive: true });
  chmodSync(".data/git-test-repos", 0o777);
  writeFileSync(
    ".data/git-test/pi-runtime-token",
    "runtime-http-only-fixture-token-32-characters",
    { mode: 0o644 },
  );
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
      "subjectAltName=DNS:git-fixture",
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
  command("docker", [...compose, "down", "--remove-orphans"]);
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
    ["--import", "tsx", "--test", "tests/integration/identity.test.ts"],
    {
      ...process.env,
      FORGIA_TEST_URL: `http://127.0.0.1:${process.env.FORGIA_TEST_PORT || 4317}`,
      FORGIA_TEST_DATABASE_URL: `postgresql://forgia:integration-only@127.0.0.1:${process.env.FORGIA_TEST_DB_PORT || 4318}/forgia_test`,
    },
  );
} finally {
  command("docker", [...compose, "down", "--remove-orphans"]);
}
