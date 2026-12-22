import { request } from "node:http";
import { randomUUID } from "node:crypto";
import {
  openSync,
  fsyncSync,
  closeSync,
  writeFileSync,
  readFileSync,
  unlinkSync,
  readdirSync,
} from "node:fs";
import { serve, read } from "./ipc.mjs";

const { run, root, lab, pi, worker, utility, network, allowed, addresses } =
  JSON.parse(readFileSync("/config.json"));
const tenants = ["a", "b"];
const agents = ["interview-worker", "implementation-worker"];
const probes = ["quota", "network", "hold", "deadline", "memory"];
const slots = new Map();
const results = new Map();
const now = () => Math.round(performance.now());
const label = "org.forgia.lab";

function api(method, path, body, missing = false) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath: "/engine.sock",
        path: "/v1.44" + path,
        method,
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(8000),
      },
      (res) => {
        if (res.statusCode >= 300) {
          res.resume();
          if (missing && res.statusCode === 404) resolve(null);
          else reject(Error(method + " " + res.statusCode));
        } else read(res).then(resolve, reject);
      },
    );
    req.on("error", reject);
    req.end(body && JSON.stringify(body));
  });
}
function journal(job, clear = false) {
  const path = "/journal/" + job.slot;
  if (clear) unlinkSync(path);
  else
    writeFileSync(
      path,
      JSON.stringify({ tenant: job.tenant, slot: job.slot, id: job.id }),
      { flag: "wx", flush: true },
    );
  const fd = openSync("/journal", "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function profile({ tenant, slot, id, kind }) {
  const ai = agents.includes(kind);
  const net = kind === "network";
  const cmd = ai
    ? ["node", "/app/runtime/tests/lab/agent.mjs", kind]
    : net
      ? ["sh", "network.sh", allowed, ...addresses]
      : ["node", "probe.mjs", kind];
  const mounts = [root + "/" + tenant + "/source:/source:ro"];
  if (ai)
    mounts.push(
      lab + ":/app/tests/runner-lab:ro",
      pi + ":/app/runtime/tests/lab:ro",
      root + "/" + tenant + "/" + kind + ":/channel:ro",
    );
  return {
    Image: ai ? worker : utility,
    User: net ? "0:0" : "1000:1000",
    Entrypoint: [
      "/usr/bin/timeout",
      "-s",
      "KILL",
      kind === "hold" ? "8" : "30",
    ],
    Cmd: cmd,
    Env: ["HOME=/tmp", "TENANT=" + tenant, "FORGIA_PI_FIXTURE=1"],
    Labels: { [label]: run, slot, attempt: id },
    HostConfig: {
      NetworkMode: net ? network : "none",
      IpcMode: "none",
      CgroupnsMode: "private",
      Binds: mounts,
      ReadonlyRootfs: true,
      CapDrop: ["ALL"],
      CapAdd: net ? ["NET_ADMIN", "SETPCAP", "SETGID", "SETUID"] : [],
      SecurityOpt: ["no-new-privileges"],
      RestartPolicy: { Name: "no" },
      LogConfig: {
        Type: "local",
        Config: { "max-size": "16k", "max-file": "1", compress: "false" },
      },
      Memory: (ai ? 512 : 128) * 2 ** 20,
      MemorySwap: (ai ? 512 : 128) * 2 ** 20,
      NanoCpus: ai ? 1e9 : 5e8,
      PidsLimit: 32,
      Tmpfs: {
        "/tmp": "rw,nosuid,nodev,noexec,size=8m,nr_inodes=128,mode=1777",
      },
    },
  };
}
async function inspect(job) {
  const info = await api(
    "GET",
    "/containers/forgia-" + job.id + "/json",
    undefined,
    true,
  );
  if (info) {
    const tags = info.Config.Labels;
    if (
      tags[label] !== run ||
      tags.slot !== job.slot ||
      tags.attempt !== job.id
    )
      throw Error("ownership");
  }
  return info;
}
async function finish(job, reason) {
  job.state = "cleaning";
  const t = now();
  try {
    const info = await inspect(job);
    if (info?.State.Paused) throw Error("paused");
    if (info) await api("DELETE", "/containers/" + info.Id + "?force=1&v=1");
    if (await inspect(job)) throw Error("uncertain");
    journal(job, true);
    results.set(job.id, {
      tenant: job.tenant,
      reason,
      code: info?.State.Running ? null : info?.State.ExitCode,
      oom: info?.State.OOMKilled,
      start: job.start,
      cleanup: now() - t,
      total: job.t === undefined ? undefined : now() - job.t,
    });
    if (results.size > 64) results.delete(results.keys().next().value);
    slots.delete(job.slot);
  } catch {
    job.state = "quarantine";
  }
}

async function start(tenant, kind) {
  if (!agents.includes(kind) && !probes.includes(kind)) throw Error("profile");
  const slot = tenant + "-" + (agents.includes(kind) ? kind : "shell");
  if (slots.has(slot)) throw Error("occupied");
  const job = {
    id: randomUUID(),
    tenant,
    kind,
    slot,
    t: now(),
    state: "starting",
  };
  slots.set(slot, job);
  try {
    journal(job);
    const { Id } = await api(
      "POST",
      "/containers/create?name=forgia-" + job.id,
      profile(job),
    );
    await api("POST", "/containers/" + Id + "/start");
    job.start = now() - job.t;
    job.beat = now();
    job.deadline = now() + (kind === "deadline" ? 1200 : 25000);
    job.state = "running";
    return { id: job.id };
  } catch (error) {
    console.error("start", error.message);
    job.state = "quarantine";
    throw error;
  }
}

function handle(tenant, m) {
  const own = [...slots.values()].filter((job) => job.tenant === tenant);
  const keys = Object.keys(m).sort().join(",");
  if (keys === "op" && m.op === "status")
    return own.map(({ id, kind, state }) => ({ id, kind, state }));
  if (keys === "kind,op" && m.op === "start") return start(tenant, m.kind);
  if (keys !== "id,op" || typeof m.id !== "string") throw Error("schema");
  const job = own.find((job) => job.id === m.id);
  if (m.op === "result") {
    if (job) return { state: job.state };
    const result = results.get(m.id);
    if (result?.tenant === tenant) return result;
  }
  if (job?.state === "running") {
    if (m.op === "cancel") {
      job.cancel = true;
      return true;
    }
    if (m.op === "heartbeat") {
      job.beat = now();
      return true;
    }
  }
  throw Error("operation");
}

async function watch(job) {
  if (job.state !== "running" || job.busy) return;
  job.busy = true;
  try {
    const info = await inspect(job);
    if (!info) throw Error("lost");
    if (job.cancel) await finish(job, "cancel");
    else if (now() > job.deadline) await finish(job, "timeout");
    else if (now() - job.beat > 2200) await finish(job, "lost-runner");
    else if (!info.State.Running) await finish(job, "exit");
  } catch {
    job.state = "quarantine";
  } finally {
    job.busy = false;
  }
}

for (const slot of readdirSync("/journal")) {
  const job = JSON.parse(readFileSync("/journal/" + slot));
  if (
    job.slot !== slot ||
    !tenants.includes(job.tenant) ||
    !/^[a-f0-9-]{36}$/.test(job.id)
  )
    throw Error("invalid journal");
  slots.set(slot, job);
  await finish(job, "recovery");
}
for (const tenant of tenants)
  serve("/control/" + tenant + "/launch", (m) => handle(tenant, m));
setInterval(() => {
  for (const job of slots.values()) void watch(job);
}, 80);
