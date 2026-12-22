import { execFileSync } from "node:child_process";

// The container user owns checkout files. Its UID need not match the host runner.
export function integrationExec(
  service: "forgia" | "git-fixture" | "forgia-runner",
  args: string[],
  input?: Buffer | string,
) {
  const project = isolatedProject();
  return execFileSync(
    "docker",
    [
      "compose",
      "--project-directory",
      ".",
      "-p",
      project,
      "-f",
      "tests/compose/integration.yaml",
      ...(service === "forgia-runner"
        ? ["-f", "tests/compose/implementations.yaml"]
        : []),
      "exec",
      "-T",
      service,
      ...args,
    ],
    { input, stdio: ["pipe", "pipe", "pipe"] },
  );
}

function isolatedProject() {
  const project = process.env.FORGIA_TEST_PROJECT;
  if (!project || !/^forgia-identity-test-[a-f0-9-]{36}$/.test(project))
    throw new Error("Missing isolated integration project");
  return project;
}

export function integrationFault(action: "pause" | "unpause" | "restart") {
  const args =
    action === "restart"
      ? ["restart", "--timeout", "1", "forgia"]
      : [action, "database"];
  execFileSync(
    "docker",
    [
      "compose",
      "--project-directory",
      ".",
      "-p",
      isolatedProject(),
      "-f",
      "tests/compose/integration.yaml",
      ...args,
    ],
    { stdio: "pipe", timeout: 20000 },
  );
}

// Bring down only the disposable web process while reconstructing the
// pre-upgrade schema. Exercise the exact migrator shipped with its image.
export async function upgradeIntegration(prepare: () => Promise<void>) {
  const compose = (...args: string[]) =>
    execFileSync(
      "docker",
      [
        "compose",
        "--project-directory",
        ".",
        "--env-file",
        "/dev/null",
        "-p",
        isolatedProject(),
        "-f",
        "tests/compose/integration.yaml",
        ...args,
      ],
      { stdio: "pipe", timeout: 60000 },
    );
  compose("stop", "--timeout", "2", "forgia");
  await prepare();
  compose("run", "--rm", "--no-deps", "migrator");
  compose("start", "forgia");
}

export function identityReplica(action: "join" | "kill" | "recover") {
  const commands = {
    join: ["up", "-d", "--wait", "--no-deps", "successor"],
    kill: ["kill", "-s", "SIGKILL", "forgia"],
    recover: ["start", "forgia"],
  };
  const compose = (...args: string[]) =>
    execFileSync(
      "docker",
      [
        "compose",
        "--project-directory",
        ".",
        "--env-file",
        "/dev/null",
        "-p",
        isolatedProject(),
        "-f",
        "tests/compose/integration.yaml",
        "-f",
        "tests/compose/identity.yaml",
        "--profile",
        "failover",
        ...args,
      ],
      { stdio: "pipe", timeout: 30000 },
    );
  compose(...commands[action]);
  if (action === "join") {
    // The second replica needs the same test trust store and runtime token.
    // An empty bind created by the daemon can also break non-root cleanup.
    compose(
      "exec",
      "-T",
      "successor",
      "sh",
      "-ec",
      "test -s /git-test/ca.pem && test -s /git-test/pi-runtime-token",
    );
  }
}
