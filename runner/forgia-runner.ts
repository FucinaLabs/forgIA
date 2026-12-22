import { parseArgs } from "node:util";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { deliverySchema, runnerCapacity } from "../shared/schemas/runner.ts";
import { connect } from "./identity.ts";
import { adapter, executeDelivery } from "./worker.ts";
import { Refused } from "./transport.ts";

const { values } = parseArgs({
  options: {
    state: { type: "string", default: "/var/lib/forgia/node" },
    bootstrap: {
      type: "string",
      default: "/var/lib/forgia/runner-bootstrap/bootstrap.json",
    },
    executor: { type: "string" },
    implementation: { type: "string", default: "1" },
    interview: { type: "string", default: "1" },
  },
});
const capacity = runnerCapacity.parse({
  interview: Number(values.interview),
  implementation: Number(values.implementation),
});
const dir = values.state;
process.umask(0o077);
const shutdown = new AbortController();
const { signal } = shutdown;
let rotate = false;
process.on("SIGHUP", () => {
  rotate = true;
});
process.on("SIGINT", () => shutdown.abort());
process.on("SIGTERM", () => shutdown.abort());
const delay = (ms: number) =>
  sleep(ms, undefined, { signal }).catch(() => undefined);

async function cleanup() {
  for (const file of await readdir(dir)) {
    if (!/^[a-f0-9-]{36}\.json$/.test(file)) continue;
    const path = join(dir, file);
    if ((await stat(path)).mtimeMs < Date.now() - 86400000)
      await rm(path, { force: true });
  }
}

async function serve(node: Awaited<ReturnType<typeof connect>>) {
  const tasks = new Map<
    string,
    { kind: "implementation" | "interview"; done: Promise<void> }
  >();
  const execute = adapter(values.executor ?? "");
  let available = false;
  async function announce() {
    while (!signal.aborted) {
      try {
        await node.rotate(rotate);
        rotate = false;
        const ready =
          !!values.executor &&
          !!(await stat(values.executor).catch(() => null))?.isSocket();
        const response = await node.send(
          { action: "heartbeat", capacity, available: ready },
          signal,
        );
        const { renewMs } = z
          .object({ renewMs: z.int().positive() })
          .parse(response);
        available = ready;
        await delay(renewMs);
      } catch (error) {
        available = false;
        if (error instanceof Refused && error.status === 403) shutdown.abort();
        await delay(1000);
      }
    }
  }
  const heartbeats = announce();
  while (!signal.aborted) {
    const free = { ...capacity };
    for (const task of tasks.values()) free[task.kind]--;
    if (!available || !(free.implementation || free.interview)) {
      await delay(200);
      continue;
    }
    try {
      const result = await node.send(
        {
          action: "pull",
          active: [...tasks.keys()],
          free,
          waitMs: free.implementation ? 20000 : 1000,
        },
        signal,
      );
      if (!result) {
        await delay(100);
        continue;
      }
      const delivery = deliverySchema.parse(result);
      const { exchangeId, kind, runnerId } = delivery;
      if (runnerId !== node.id || free[kind] <= 0 || tasks.has(exchangeId))
        throw Error("Invalid assignment");
      const done = executeDelivery(dir, delivery, node.send, execute, signal)
        .catch(() => {
          if (!signal.aborted) console.warn("Assignment interrupted");
        })
        .finally(() => tasks.delete(exchangeId));
      tasks.set(exchangeId, { kind, done });
    } catch {
      await delay(500);
    }
  }
  await Promise.all([
    heartbeats,
    ...Array.from(tasks.values(), (task) => task.done),
  ]);
}

await mkdir(dir, { recursive: true, mode: 0o700 });
await cleanup();
while (!signal.aborted) {
  try {
    await serve(await connect(dir, values.bootstrap, signal));
  } catch {
    if (!signal.aborted) {
      console.warn("Runner unavailable");
      await delay(3000);
    }
  }
}
