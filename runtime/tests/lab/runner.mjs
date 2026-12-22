import { readFileSync, existsSync } from "node:fs";
import assert from "node:assert/strict";
import {
  readDecryptedSessionFile,
  writeEncryptedSessionFile,
} from "../../session-files.ts";
import { call, serve } from "../../../tests/runner-lab/ipc.mjs";

assert(!existsSync("/var/run/docker.sock") && !existsSync("/engine.sock"));
const key = readFileSync("/state/key", "hex");
const launch = (m) => call("/control/launch", m);
const active = new Set();
setInterval(() => {
  for (const id of active) launch({ op: "heartbeat", id }).catch(() => {});
}, 300);
for (const kind of ["interview-worker", "implementation-worker"]) {
  const file = "/state/" + kind;
  const scope = kind + "/project/session";
  serve("/" + kind + "/session", async (m) => {
    if (m.op === "read") {
      const data = await readDecryptedSessionFile(file, key, scope, 1);
      return { history: data?.toString() || "" };
    }
    if (m.op !== "save" || typeof m.history !== "string")
      throw Error("invalid");
    await writeEncryptedSessionFile(
      file,
      Buffer.from(m.history),
      key,
      scope,
      1,
    );
    return true;
  });
}
serve("/driver/run", async (m) => {
  if (m.op !== "start") return launch(m);
  const response = await launch(m);
  if (response.id) active.add(response.id);
  return response;
});
setInterval(async () => {
  try {
    const jobs = await launch({ op: "status" });
    for (const id of active)
      if (!jobs.some((j) => j.id === id)) active.delete(id);
  } catch {}
}, 1000).unref();
