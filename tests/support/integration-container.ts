import { execFileSync } from "node:child_process";

// The container user owns checkout files. Its UID need not match the host runner.
export function integrationExec(
  service: "forgia" | "git-fixture",
  args: string[],
  input?: Buffer | string,
) {
  const project = process.env.FORGIA_TEST_PROJECT;
  if (!project || !/^forgia-identity-test-[a-f0-9-]{36}$/.test(project))
    throw new Error("Missing isolated integration project");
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
      "exec",
      "-T",
      service,
      ...args,
    ],
    { input, stdio: ["pipe", "pipe", "pipe"] },
  );
}
