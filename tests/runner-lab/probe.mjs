import { checkScope } from "./common.mjs";
import {
  readFileSync,
  writeFileSync,
  existsSync,
  statfsSync,
  unlinkSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { lookup } from "node:dns/promises";
import { checkListeners, fetchLocal } from "./listeners.mjs";

checkScope();
assert(!existsSync("/channel"));
const mode = process.argv[2];
const cgroup = (file) => readFileSync("/sys/fs/cgroup/" + file, "utf8").trim();
assert.equal(cgroup("memory.max"), "134217728");
assert.equal(cgroup("pids.max"), "32");
assert.equal(cgroup("cpu.max"), "50000 100000");

if (mode === "quota") {
  const cpu = () => Number(cgroup("cpu.stat").match(/nr_throttled (\d+)/)[1]);
  const initial = cpu();
  const until = performance.now() + 900;
  while (performance.now() < until) Math.sqrt(performance.now());
  assert(cpu() > initial);
  const children = [];
  try {
    for (let i = 0; i < 32; i++) {
      const child = spawn("sleep", ["10"]);
      try {
        await once(child, "spawn");
        children.push(child);
      } catch (e) {
        assert.equal(e.code, "EAGAIN");
        break;
      }
    }
    assert(children.length > 0 && children.length < 32);
    assert.match(cgroup("pids.events"), /max [1-9]/);
  } finally {
    for (const child of children) child.kill();
  }
  const stat = () => statfsSync("/tmp");
  assert.equal(stat().blocks * stat().bsize, 8 * 2 ** 20);
  assert.equal(stat().files, 128);
  const data = Buffer.alloc(2 ** 20, 1);
  for (let i = 0; i < 8; i++) writeFileSync("/tmp/" + i, data);
  assert.equal(stat().bfree, 0);
  assert.throws(() => writeFileSync("/tmp/overflow", "x"), { code: "ENOSPC" });
  for (let i = 0; i < 8; i++) unlinkSync("/tmp/" + i);
  const files = stat().ffree;
  for (let i = 0; i < files; i++) writeFileSync("/tmp/inode" + i, "");
  assert.equal(stat().ffree, 0);
  assert(stat().bfree > 0);
  assert.throws(() => writeFileSync("/tmp/extra", ""), { code: "ENOSPC" });
} else if (mode === "memory") {
  const oom = () => Number(cgroup("memory.events").match(/oom_kill (\d+)/)[1]);
  const before = oom();
  const child = spawn(process.execPath, [
    "-e",
    "const pages=[];for(let i=0;i<24;i++)pages.push(Buffer.alloc(8*2**20,1))",
  ]);
  const [, signal] = await once(child, "exit");
  assert.equal(signal, "SIGKILL");
  assert(oom() > before);
} else if (mode === "network") {
  await checkListeners(true);
  const endpoints = await lookup("service", { all: true, order: "verbatim" });

  const ip = (family) => endpoints.find((e) => e.family === family).address;
  assert.equal(await fetchLocal(ip(4)), "fixture");
  await assert.rejects(fetchLocal("[" + ip(6) + "]"));
  await lookup("protected");
  for (const port of [8080, 5432, 2375, 443])
    await assert.rejects(fetchLocal("protected", port));
} else {
  const child = spawn("/bin/sh", ["-c", "exec sleep 60"], {
    detached: true,
    stdio: "ignore",
  });
  await once(child, "spawn");
  writeFileSync("/tmp/ready", String(child.pid));
  await delay(60000);
}
