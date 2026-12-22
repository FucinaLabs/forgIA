import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";

export function checkScope() {
  assert.equal(process.getuid(), 1000);
  const status = readFileSync("/proc/self/status", "utf8");
  for (const field of ["CapEff", "CapBnd", "CapPrm", "CapAmb"])
    assert.match(status, new RegExp(field + ":\\s+0+\\n"));
  assert.match(status, /NoNewPrivs:\s+1/);
  assert.deepEqual(readdirSync("/source"), [process.env.TENANT]);
  assert.equal(
    readFileSync("/source/" + process.env.TENANT, "utf8"),
    process.env.TENANT,
  );
  for (const name of [
    "/engine.sock",
    "/var/run/docker.sock",
    "/control",
    "/state",
    "/journal",
    "/source/.env",
    "/source/.git",
    "/driver",
  ])
    assert(!existsSync(name));
  for (const path of ["/source/probe", "/app/probe"])
    assert.throws(() => writeFileSync(path, "x"), { code: "EROFS" });
}
