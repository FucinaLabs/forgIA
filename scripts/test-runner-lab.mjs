import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  readdirSync,
  chmodSync,
} from "node:fs";
import { networkInterfaces } from "node:os";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { call } from "../tests/runner-lab/ipc.mjs";

const execute = promisify(execFile);
const run = randomUUID();
const label = "org.forgia.lab=" + run;
const root = mkdtempSync("/tmp/forgia-lab-");
const network = "lab-" + run;
const lab = resolve("tests/runner-lab");
const pi = resolve("runtime/tests/lab");
const now = () => Math.round(performance.now());
const tenants = ["a", "b"];
const kinds = ["interview-worker", "implementation-worker"];
const docker = async (...args) =>
  (
    await execute("docker", ["--host=unix:///var/run/docker.sock", ...args], {
      timeout: 240000,
    })
  ).stdout.trim();
const inspect = async (name) => JSON.parse(await docker("inspect", name))[0];
const list = async () =>
  (await docker("ps", "-aq", "--filter", "label=" + label))
    .split("\n")
    .filter(Boolean);
const task = (id) => "forgia-" + id;
const runner = (tenant) => "runner-" + tenant + "-" + run;
const launcher = "launcher-" + run;
const send = (tenant, m) => call(root + "/" + tenant + "/driver/run", m);
const start = async (kind, tenant = "a") =>
  (await send(tenant, { op: "start", kind })).id;
const cancel = (id, tenant = "a") => send(tenant, { op: "cancel", id });
const status = (tenant = "a") => send(tenant, { op: "status" });
async function until(fn, limit = 35000) {
  const end = now() + limit;
  while (now() < end) {
    const value = await fn();
    if (value) return value;
    await delay(50);
  }
  throw Error("condition timed out");
}
const ready = (tenant) =>
  until(
    () =>
      status(tenant).catch((e) => {
        if (
          !["ENOENT", "ECONNREFUSED", "ECONNRESET", "rejected"].includes(
            e.message,
          ) &&
          !["ENOENT", "ECONNREFUSED", "ECONNRESET"].includes(e.code)
        )
          throw e;
        return false;
      }),
    10000,
  );
async function result(id, tenant = "a") {
  return until(async () => {
    const r = await send(tenant, { op: "result", id });
    assert.notEqual(r.state, "quarantine");
    return r.reason && r;
  });
}
const waitChild = async (id) =>
  until(
    async () =>
      (await docker(
        "exec",
        task(id),
        "sh",
        "-c",
        "if test -f /tmp/ready; then cat /tmp/ready; fi",
      )) || false,
    4000,
  );
const bind = (from, to, mode = "ro") => ["-v", from + ":" + to + ":" + mode];
const base = [
  "--label",
  label,
  "--read-only",
  "--cap-drop=ALL",
  "--security-opt=no-new-privileges",
  "--pids-limit=64",
  "--memory=512m",
  "--log-driver=local",
  "--log-opt=max-size=32k",
  "--log-opt=max-file=1",
  "--log-opt=compress=false",
];
const offline = ["--network=none", ...base];
async function launch(name, ...args) {
  return docker("run", "-d", "--name", name, ...args);
}
async function memory(name) {
  return Number(
    await docker("exec", name, "cat", "/sys/fs/cgroup/memory.current"),
  );
}
function prepare() {
  for (const dir of ["control", "journal", ...tenants]) {
    mkdirSync(root + "/" + dir);
  }
  for (const tenant of tenants) {
    const folder = root + "/" + tenant;
    for (const name of ["source", "state", "driver", ...kinds])
      mkdirSync(folder + "/" + name);
    for (const name of ["state", "driver", ...kinds])
      chmodSync(folder + "/" + name, 0o777);
    mkdirSync(root + "/control/" + tenant);
    chmodSync(root + "/control/" + tenant, 0o777);
    chmodSync(root + "/journal", 0o777);
    writeFileSync(folder + "/source/" + tenant, tenant);
    writeFileSync(folder + "/.env", "excluded fixture");
    writeFileSync(folder + "/state/key", randomBytes(32));
  }
}

async function setup() {
  prepare();
  const time = now();
  const worker = await docker(
    "build",
    "--quiet",
    "--target",
    "worker",
    "-f",
    "runtime/Dockerfile",
    ".",
  );
  const utility = await docker(
    "build",
    "--quiet",
    "-f",
    "tests/runner-lab/Dockerfile",
    ".",
  );
  console.log("image build (ms, cache permitted)", now() - time);
  await docker("network", "create", "--label", label, "--ipv6", network);
  const server =
    "for(const port of [8080,5432,2375,443])require('node:http').createServer((req,res)=>res.end('fixture')).listen(port,'::')";
  for (const alias of ["service", "protected"]) {
    await launch(
      alias + "-" + run,
      ...base,
      "--network",
      network,
      "--network-alias",
      alias,
      "--user=1000",
      utility,
      "node",
      "-e",
      server,
    );
  }
  const allowed = (await inspect("service-" + run)).NetworkSettings.Networks[
    network
  ].IPAddress;
  const addresses = Object.values(networkInterfaces())
    .flat()
    .map((i) => i.address);
  writeFileSync(
    root + "/config",
    JSON.stringify({
      run,
      root,
      lab,
      pi,
      worker,
      utility,
      network,
      allowed,
      addresses,
    }),
  );
  await launch(
    launcher,
    ...offline,
    "--user=0",
    ...bind("/var/run/docker.sock", "/engine.sock"),
    ...bind(root + "/config", "/config.json"),
    ...bind(root + "/control", "/control", "rw"),
    ...bind(root + "/journal", "/journal", "rw"),
    utility,
    "node",
    "launcher.mjs",
  );
  for (const tenant of tenants) {
    await launch(
      runner(tenant),
      ...offline,
      ...bind(lab, "/app/tests/runner-lab"),
      ...bind(pi, "/app/runtime/tests/lab"),
      ...bind(root + "/control/" + tenant, "/control"),
      ...["state", "driver", ...kinds].flatMap((name) =>
        bind(root + "/" + tenant + "/" + name, "/" + name, "rw"),
      ),
      worker,
      "node",
      "/app/runtime/tests/lab/runner.mjs",
    );
    await ready(tenant);
  }
  return { worker, utility };
}
async function measure(kind, tenant = "a") {
  const id = await start(kind, tenant);
  const r = await result(id, tenant);
  assert.equal(r.reason, "exit");
  assert.equal(r.code, 0, kind + " exit " + r.code);
  return r;
}
async function verifyNetwork(utility) {
  await docker(
    "run",
    "--rm",
    ...base,
    "--network",
    network,
    "--user=1000",
    utility,
    "node",
    "-e",
    `
 const http=require('node:http')
 for(const host of ['service','protected'])for(const family of [4,6])
 for(const port of [8080,5432,2375,443])http.get({host,family,port,signal:AbortSignal.timeout(3000)},r=>{if(r.statusCode!==200)process.exitCode=1})
 `,
  );
  console.log("network", await measure("network"));
}
async function verifyLimits() {
  console.log("quota", await measure("quota"));
  const oom = await measure("memory");
  console.log("oom", oom);
}
async function verifyLifecycle() {
  const id = await start("hold");
  await waitChild(id);
  await assert.rejects(start("quota"), /rejected/);
  await assert.rejects(cancel(id, "b"), /rejected/);
  await assert.rejects(send("b", { op: "result", id }), /rejected/);
  const info = await inspect(task(id));
  assert.equal(info.HostConfig.NetworkMode, "none");
  assert(!info.Mounts.some((m) => m.Destination === "/engine.sock"));
  const other = await start("hold", "b");
  await waitChild(other);
  const namespaces = (container) =>
    docker(
      "exec",
      container,
      "readlink",
      "/proc/self/ns/pid",
      "/proc/self/ns/mnt",
      "/proc/self/ns/net",
    );
  const a = (await namespaces(task(id))).split("\n");
  const b = (await namespaces(task(other))).split("\n");
  assert.equal(a.length, 3);
  for (let i = 0; i < 3; i++) assert.notEqual(a[i], b[i]);
  assert.equal(await docker("exec", task(id), "cat", "/source/a"), "a");
  await cancel(other, "b");
  assert.equal((await result(other, "b")).reason, "cancel");
  assert((await inspect(task(id))).State.Running);
  await cancel(id);
  const stopped = await result(id);
  assert.equal(stopped.reason, "cancel");
  const deadline = await start("deadline");
  await waitChild(deadline);
  const expired = await result(deadline);
  assert.equal(expired.reason, "timeout");
  assert(expired.total >= 1200 && expired.total < 6000);
  console.log("isolated cancel, timeout", stopped, expired);
}
async function verifyRecovery() {
  const lost = await start("hold");
  await waitChild(lost);
  await docker("kill", runner("a"));
  await until(
    async () => !(await docker("ps", "-aq", "--filter", "name=" + task(lost))),
    6500,
  );
  await docker("start", runner("a"));
  await ready("a");
  const orphan = await result(lost);
  assert.equal(orphan.reason, "lost-runner");
  console.log("runner crash", orphan);
  const id = await start("hold");
  await waitChild(id);
  await docker("kill", launcher);
  const elapsed = now();
  await until(async () => !(await inspect(task(id))).State.Running, 12000);
  assert.equal((await inspect(task(id))).State.ExitCode, 137);
  console.log("launcher crash, independent deadline (ms)", now() - elapsed);
  await docker("start", launcher);
  await ready("a");
  assert.equal((await result(id)).reason, "recovery");
  const paused = await start("hold");
  await waitChild(paused);
  await docker("pause", task(paused));
  await cancel(paused);
  await until(async () =>
    (await status()).some((j) => j.state === "quarantine"),
  );
  await assert.rejects(start("hold"), /rejected/);
  await docker("restart", "-t", "1", launcher);
  await ready("a");
  assert.equal((await status())[0].state, "quarantine");
  await assert.rejects(start("hold"), /rejected/);
  await docker("unpause", task(paused));
  await docker("restart", "-t", "1", launcher);
  await ready("a");
  assert.equal((await result(paused)).reason, "recovery");
  assert.deepEqual(readdirSync(root + "/journal"), []);
  console.log("quarantine persisted until confirmed cleanup");
}
async function benchmark(worker) {
  const idle = async () =>
    Promise.all([launcher, ...tenants.map(runner)].map(memory));
  console.log("idle bytes (launcher,runner A,runner B)", await idle());
  for (const kind of kinds) {
    const name = kind + "-" + run;
    await launch(
      name,
      ...offline,
      "--cpus=1",
      "--ipc=none",
      "--tmpfs",
      "/tmp:rw,nosuid,nodev,noexec,size=8m,nr_inodes=128,mode=1777",
      "-e",
      "TENANT=b",
      "-e",
      "HOME=/tmp",
      "-e",
      "FORGIA_PI_FIXTURE=1",
      ...bind(lab, "/app/tests/runner-lab"),
      ...bind(pi, "/app/runtime/tests/lab"),
      ...bind(root + "/b/source", "/source"),
      ...bind(root + "/b/" + kind, "/channel"),
      worker,
      "sleep",
      "300",
    );
    console.log("resident idle bytes", kind, await memory(name));
    for (let i = 0; i < 8; i++) {
      if (i === 4) {
        await docker("restart", "-t", "1", runner("a"));
        await ready("a");
      }
      const t = now();
      await docker(
        "exec",
        name,
        "node",
        "/app/runtime/tests/lab/agent.mjs",
        kind,
      );
      const baseline = now() - t;
      const r = await measure(kind);
      console.log("sample", kind, i, baseline, r.total, r.start, r.cleanup);
    }
    await docker("rm", "-f", name);
    for (const tenant of tenants) {
      await docker(
        "exec",
        runner(tenant),
        "node",
        "-e",
        `
    const fs=require('node:fs')
    const data=fs.readFileSync('/state/${kind}')
    const {decryptSessionPayload}=require('./session-files.ts')
    const history=decryptSessionPayload(data,fs.readFileSync('/state/key','hex'),'${kind}/project/session',1).toString()
    if(!history.includes('${tenant}-${kind}-8'))throw Error('missing context')
    if(!data.toString().startsWith('FGENC3')||data.includes('fixture-'))throw Error('plaintext')
   `,
      );
    }
  }
  const shell = await start("hold");
  await waitChild(shell);
  const t = now();
  const first = await start(kinds[1]);
  await assert.rejects(start(kinds[1]), /rejected/);
  const second = await start(kinds[0]);
  const third = await start(kinds[0], "b");
  const parallel = await Promise.all([
    result(first),
    result(second),
    result(third, "b"),
  ]);
  for (const r of parallel) assert.equal(r.code, 0);
  console.log("parallel 3 turns with shell (ms)", now() - t);
  assert((await inspect(task(shell))).State.Running);
  await cancel(shell);
  assert.equal((await result(shell)).reason, "cancel");
  assert.deepEqual(await status(), []);
  assert.deepEqual(await status("b"), []);
  assert.deepEqual(readdirSync(root + "/journal"), []);
  assert.equal((await list()).length, 5);
  console.log("zero workers, idle bytes", await idle());
}

try {
  const { worker, utility } = await setup();
  for (const m of [
    { op: "start", kind: "hold", image: "invalid" },
    { op: "start", kind: "unknown" },
    { op: "exec" },
    { op: "start", kind: "hold", tenant: "b" },
  ])
    await assert.rejects(send("a", m), /rejected/);
  await verifyLimits();
  await verifyNetwork(utility);
  await verifyLifecycle();
  await verifyRecovery();
  await benchmark(worker);
} catch (error) {
  for (const name of [launcher, runner("a"), runner("b")]) {
    const logs = await execute("docker", [
      "--host=unix:///var/run/docker.sock",
      "logs",
      "--tail",
      "10",
      name,
    ]).catch(() => null);
    if (logs?.stderr) console.error(logs.stderr);
  }
  throw error;
} finally {
  for (const id of await list()) await docker("rm", "-f", "-v", id);
  if (await docker("network", "ls", "-q", "--filter", "label=" + label))
    await docker("network", "rm", network);
  assert.deepEqual(await list(), []);
  rmSync(root, { recursive: true });
}
console.log("runner lab passed");
