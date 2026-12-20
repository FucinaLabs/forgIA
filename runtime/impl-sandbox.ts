import { execFile } from "node:child_process";
import { chmod, lstat, readFile, readdir, rmdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { ImplStepInput } from "./impl-contract.ts";

const run = promisify(execFile);

// The supervisor owns these directories. Borrow the new group solely in a
// short-lived process so simultaneous requests cannot change its credentials.
async function grant(path: string, id: string, mode: number) {
  const info = await lstat(path);
  if (
    !info.isDirectory() ||
    info.uid !== process.getuid?.() ||
    (info.mode & 0o777) !== 0o700
  )
    throw Error("step-gate-invalid");
  await run(
    "setpriv",
    ["--regid=" + id, "--clear-groups", "--", "chgrp", id, "--", path],
    { timeout: 5000 },
  );
  await chmod(path, mode);
}

export async function grantStep(input: ImplStepInput, temp: string) {
  const first = input.repositories[0];
  if (
    !first ||
    !Number.isInteger(input.sandboxId) ||
    input.sandboxId < 2000 ||
    input.sandboxId > 2147483647
  )
    throw Error("step-identity-invalid");
  const dir = dirname(first.path);
  if (
    dir.split("/")[2] !== input.stepId ||
    !input.repositories.every((repo) => repo.path === dir + "/" + repo.id)
  )
    throw Error("step-scope-invalid");
  const gate = join(
    process.env.FORGIA_IMPL_WORKSPACES_DIR || "/workspaces",
    dir,
  );
  const identity = String(input.sandboxId);
  await grant(temp, identity, 0o770);
  await grant(gate, identity, 0o710);
  return {
    gate,
    agentLauncher: "/usr/local/bin/forgia-step",
    args: [
      "--reuid=" + identity,
      "--regid=1000",
      "--groups=" + identity,
      "--inh-caps=-all",
      "--ambient-caps=-all",
      "--bounding-set=-all",
      "--",
    ],
  };
}

// Only the supervisor can create or rename entries at the tmpfs root.
// The step UID can remove its own 0700 subdirectories. Never follow links
// or run a command from the workspace. The supervisor removes the empty gate.
export async function removeStepTemp(temp: string, args?: string[]) {
  if (args) {
    await run(
      "setpriv",
      [...args, "/usr/bin/find", temp, "-mindepth", "1", "-delete"],
      { timeout: 5000, env: { PATH: "/usr/bin:/bin" } },
    );
  }
  await rmdir(temp);
}

// A detached command may outlive the agent and its process group. Only the
// trusted supervisor reads procfs. Never signal a PID collected in a scan.
async function hasStepProcess(sandboxId: number) {
  for (const pid of await readdir("/proc")) {
    if (!/^[0-9]+$/.test(pid)) continue;
    let status: string;
    try {
      status = await readFile("/proc/" + pid + "/status", "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    const uid = /^Uid:\s+(\d+)/m.exec(status);
    if (!uid) throw Error("step-process-unknown");
    if (Number(uid[1]) === sandboxId) return true;
  }
  return false;
}

export async function assertStepStopped(sandboxId: number) {
  // Independent check for processes with this UID outside the launcher's
  // descendant tree. This is not a per-step PID namespace.
  await new Promise((resolve) => setTimeout(resolve, 30));
  for (let pass = 0; pass < 2; pass++) {
    if (await hasStepProcess(sandboxId)) throw Error("step-process-remains");
  }
}
