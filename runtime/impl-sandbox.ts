import { execFile } from "node:child_process";
import { chmod, lstat } from "node:fs/promises";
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
