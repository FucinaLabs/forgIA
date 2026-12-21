// Run inside each coordinator with the directory produced by a real job.
import assert from "node:assert/strict";
import { readFile, readdir, utimes, access, writeFile } from "node:fs/promises";
import { join } from "node:path";
const [kind, id] = process.argv.slice(-2);
assert.match(id, /^[a-f0-9-]{36}$/);
const base = "http://127.0.0.1:" + (kind === "pi" ? 4319 : 4321);
const token = (await readFile("/run/secrets/pi-runtime-token", "utf8")).trim();
const call = async (path, data, status = 200) => {
  const res = await fetch(base + path, {
    method: data ? "POST" : "GET",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
    },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(6000),
  });
  assert.equal(res.status, status, path);
  return res.json();
};
const dir = join("/sessions", id);
const files = async () => (await readdir(dir)).sort();
const expected =
  kind === "pi"
    ? ["epoch-2.jsonl"]
    : ["coder", "planner", "reviewer", "supervisor"].map(
        (role) => role + "-epoch-2.jsonl",
      );
const obsolete = kind === "pi" ? "epoch-0.jsonl" : "planner-epoch-1.jsonl";
assert.deepEqual(await files(), [...expected, obsolete].sort());
const saved = await Promise.all(
  expected.map((name) => readFile(join(dir, name))),
);
for (const data of saved)
  assert.equal(data.subarray(0, 6).toString(), "FGENC3");
assert.equal((await fetch(base + "/sessions")).status, 401);
assert.ok(!(await call("/sessions")).ids.includes(id));
const old = new Date(Date.now() - 26 * 3600000);
const tmp = join(dir, obsolete + ".abcdef.tmp");
await writeFile(tmp, "interrupted");
await utimes(tmp, old, old);
const fresh = expected[0] + ".1234.tmp";
await writeFile(join(dir, fresh), "pending");
await utimes(dir, old, old);
assert.ok((await call("/sessions")).ids.includes(id));
assert.ok(!(await call("/sessions?after=" + id)).ids.includes(id));
const prune = "/sessions/" + id + "/prune";
await call(prune, { epoch: -1 }, 503);
assert.ok((await files()).includes(obsolete));
assert.deepEqual(await call(prune, { epoch: 2 }), { ok: true });
assert.deepEqual(await files(), [...expected, fresh].sort());
for (const [i, name] of expected.entries())
  assert.deepEqual(await readFile(join(dir, name)), saved[i]);
if (kind === "impl") {
  assert.deepEqual(await call("/release/" + id, {}), { ok: true });
  await assert.rejects(access(dir), { code: "ENOENT" });
  assert.deepEqual(await call("/release/" + id, {}), { ok: true });
}
