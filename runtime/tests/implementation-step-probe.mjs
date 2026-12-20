// Executed inside the disposable Compose worker under its normal supervisor identity.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  writeFile,
  readFile,
  readdir,
  stat,
} from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { grantStep, removeStepTemp } from "file:///app/runtime/impl-sandbox.ts";
import { resolveConfinedRepos } from "file:///app/runtime/repo-tools.ts";

const org = randomUUID(),
  project = randomUUID();
async function step(sandboxId) {
  const stepId = randomUUID(),
    id = randomUUID();
  const dir = [org, project, stepId].join("/");
  const path = dir + "/" + id;
  const gate = join("/workspaces", dir);
  const repo = join(gate, id);
  await mkdir(gate, { recursive: true, mode: 0o711 });
  await chmod(gate, 0o700);
  await mkdir(repo);
  await chmod(repo, 0o2770);
  await writeFile(join(repo, "readable"), "fixture", { mode: 0o660 });
  const temp = await mkdtemp("/tmp/step-probe-");
  const input = {
    stepId,
    sandboxId,
    repositories: [
      { id, path, name: "scope", commit: "a".repeat(40), rules: [] },
    ],
  };
  const grant = await grantStep(input, temp);
  assert.equal(grant.gate, gate);
  assert.equal(
    (await resolveConfinedRepos("/workspaces", input.repositories))[0].realRoot,
    repo,
  );
  return { ...grant, temp, repo, sandboxId };
}
const orphan = process.argv.includes("orphan");
const cancel = process.argv.includes("cancel");
const offset = orphan ? 3200 : cancel ? 4200 : 2200;
const a = await step(offset + 1);
const b = await step(offset + 2);
if (!orphan && !cancel) {
  // Check the launcher itself before the supervisor's independent UID scan.
  const run = (script) =>
    spawnSync(a.agentLauncher, [...a.args, "/bin/sh", "-c", script], {
      stdio: "ignore",
      timeout: 5000,
    }).status;
  assert.equal(run("sleep 0.01 & wait"), 0);
  assert.equal(run("exit 1"), 1);
  assert.equal(
    run("exit 125"),
    1,
    "an agent cannot request retirement by exit status",
  );
  assert.equal(
    run("setsid sleep 2 &"),
    125,
    "agent success must be withheld while a detached descendant is alive",
  );
}
for (const [self, other] of [
  [a, b],
  [b, a],
]) {
  execFileSync(
    "setpriv",
    [
      ...self.args,
      process.execPath,
      "--input-type=module",
      "-e",
      `
 import assert from "node:assert/strict";
 import {readFileSync,writeFileSync,realpathSync,chmodSync,mkdirSync,symlinkSync} from "node:fs";
 const [id,own,temp,sibling,siblingTemp]=process.argv.slice(1);
 assert.equal(process.getuid(),Number(id));
 assert.equal(realpathSync(own),own);
 assert.equal(readFileSync(own+"/readable","utf8"),"fixture");
 writeFileSync(own+"/mine","ok");
 writeFileSync(own+"/single-file",Buffer.alloc(1024*1024));
 assert.throws(()=>writeFileSync(own+"/single-file","x",{flag:"a"}),{code:"EFBIG"});
 writeFileSync(temp+"/mine","ok");
 mkdirSync(temp+"/private",{mode:0o700});
 writeFileSync(temp+"/private/marker","temporary");
 symlinkSync(own+"/mine",temp+"/link");
 for (const dir of ["/tmp","/var/tmp","/dev/shm"]) {
   assert.throws(()=>writeFileSync(dir+"/marker-"+id,"shared"),e=>["EACCES","EROFS","ENOENT"].includes(e.code));
 }
 assert.throws(()=>readFileSync(sibling+"/readable"),{code:"EACCES"});
 assert.throws(()=>writeFileSync(sibling+"/mine","changed"),{code:"EACCES"});
 assert.throws(()=>writeFileSync(siblingTemp+"/mine","changed"),{code:"EACCES"});
 assert.throws(()=>chmodSync(sibling+"/..",0o777));
 assert.throws(()=>readFileSync("/run/secrets/pi-runtime-token"),{code:"EACCES"});
 assert.match(readFileSync("/proc/self/status","utf8"),/^CapEff:\\s+0+$/m);
 `,
      String(self.sandboxId),
      self.repo,
      self.temp,
      other.repo,
      other.temp,
    ],
    { timeout: 5000 },
  );
}
// A supervisor-owned private directory makes a partial cleanup observable.
const locked = join(a.temp, "unreadable");
await mkdir(locked, { mode: 0o700 });
await writeFile(join(locked, "file"), "test");
await assert.rejects(removeStepTemp(a.temp, a.args));
await chmod(locked, 0o770);
for (const self of [a, b]) {
  await removeStepTemp(self.temp, self.args);
  await assert.rejects(access(self.temp), { code: "ENOENT" });
  assert.equal(await readFile(join(self.repo, "mine"), "utf8"), "ok");
}
await chmod(a.gate, 0o700);
execFileSync("setpriv", [
  ...a.args,
  "test",
  "!",
  "-r",
  join(a.repo, "readable"),
]);

// Exercise the actual coordinator, worker server and credential drop.
const stepId = randomUUID();
const repoId = randomUUID();
const sessionKey = randomUUID();
const branch = "forgia/probe";
const dir = [org, project, stepId].join("/");
const gate = join("/workspaces", dir);
await mkdir(gate, { mode: 0o700 });
await mkdir(join(gate, repoId), { mode: 0o755 });
const input = {
  stepId,
  sandboxId: offset + 3,
  implementationId: sessionKey,
  sessionKey,
  sessionEpoch: 1,
  role: "planner",
  cycle: 0,
  maxReviewCycles: 3,
  branchName: branch,
  timeoutMs: 30000,
  provider: "fixture",
  model: "fixture",
  apiKey: "",
  ticket: { id: "1", title: "Test", description: "Plan", status: "open" },
  repositories: [
    {
      id: repoId,
      name: "scope",
      baseBranch: "main",
      baseCommit: "a".repeat(40),
      path: dir + "/" + repoId,
      rules: [],
    },
  ],
  task: "Plan the fixture",
  context: { userFollowups: [], history: [] },
};
if (orphan) {
  // Model a command reparented to init, outside the agent process group.
  // This probe runs only inside the disposable worker PID namespace.
  const sandbox = await step(input.sandboxId);
  execFileSync("setpriv", [
    ...sandbox.args,
    process.execPath,
    "--input-type=module",
    "-e",
    `
     import {spawn} from "node:child_process";
     const child=spawn("sleep",["45"],{stdio:"ignore",detached:true});
     child.unref();
  `,
  ]);
  console.log("Detached probe started");
}
async function dispatch(input, endpoint = "/step") {
  return fetch("http://impl-coordinator:4321" + endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization:
        "Bearer " +
        (await readFile("/run/secrets/pi-runtime-token", "utf8")).trim(),
    },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(35000),
  });
}
if (cancel) {
  const repo = join(gate, repoId);
  await chmod(repo, 0o2770);
  const build = dispatch({
    ...input,
    role: "coder",
    task: "fixture-live-build",
  });
  for (let i = 0; ; i++) {
    if ((await readdir(repo)).includes("build-running")) break;
    if (i >= 200) throw Error("Build did not start");
    await delay(50);
  }
  console.log("Cancelling active build", gate);
  const abort = await dispatch({}, "/abort/" + stepId);
  assert.equal((await abort.json()).aborted, true);
  assert.equal((await (await build).json()).code, "runtime-timeout");
  // The retiring worker also terminates this in-container probe.
  await delay(5000);
  throw Error("Worker remained alive after launcher cancellation");
}
const response = await dispatch(input);
const body = await response.json();
assert.equal(response.status, 200, body.code ?? body.error);
assert.equal(body.role, "planner");
assert.ok(body.plan.length);
assert.equal((await stat(gate)).mode & 0o777, 0o700);
assert.ok(
  !(await readdir("/tmp")).some((name) => name.startsWith("forgia-impl-turn-")),
);

// One call is available. The fixture lists files, then tries to write.
// The second tool must fail before making any change to the scratch copy.
const limitedId = randomUUID();
const limitedDir = join(org, project, limitedId);
const limitedGate = join("/workspaces", limitedDir);
await mkdir(limitedGate, { mode: 0o700 });
const limitedRepo = join(limitedGate, repoId);
await mkdir(limitedRepo);
await chmod(limitedRepo, 0o2770);
const quotaSession = randomUUID();
const limited = await dispatch({
  ...input,
  stepId: limitedId,
  sandboxId: 2205,
  implementationId: quotaSession,
  sessionKey: quotaSession,
  role: "coder",
  task: "fixture-quota",
  repositories: [{ ...input.repositories[0], path: join(limitedDir, repoId) }],
});
assert.equal(limited.status, 502);
assert.equal((await limited.json()).code, "tool-limit");
assert.deepEqual(await readdir(limitedRepo), []);
assert.equal((await stat(limitedGate)).mode & 0o777, 0o700);
