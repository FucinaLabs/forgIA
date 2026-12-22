import { cluster } from "./cluster.mjs";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { rm, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type pg from "pg";
import { authority } from "../../server/domains/runners/authority";
import {
  closeDatabases,
  getRootDatabase,
  getSchedulerDatabase,
} from "../../server/lib/database";
import { client, Refused } from "../../runner/transport";
import { executeDelivery } from "../../runner/worker";

Object.assign(process.env, {
  FORGIA_RUNNER_MODE: "self-hosted",
  FORGIA_RUNNER_LEASE_SECONDS: "90",
  FORGIA_RUNNER_RENEW_SECONDS: "20",
  FORGIA_RUNNER_MARGIN_SECONDS: "10",
  FORGIA_IMPL_WORKERS: "2",
  FORGIA_IMPL_MAX_CONCURRENT_PER_USER: "2",
  FORGIA_IMPL_MAX_CONCURRENT_PER_ORG: "2",
  FORGIA_IMPL_MAX_CONCURRENT_PER_PROJECT: "2",
});
const { timing } = await import("../../server/domains/runners/config");
const { manage } = await import("../../server/domains/runners/registry");
const { listenRunner } = await import("../../server/domains/runners/server");

async function partition(dir: string) {
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  const beats: number[] = [];
  const id = randomUUID();
  const receipt = {
    remainingMs: timing.lease * 1000,
    renewMs: timing.renewMs,
    marginMs: timing.marginMs,
    cursor: 0,
  };
  await assert.rejects(
    executeDelivery(
      dir,
      {
        ...receipt,
        exchangeId: id,
        jobId: id,
        runnerId: id,
        attempt: 1,
        organizationId: id,
        projectId: id,
        implementationId: id,
        kind: "implementation",
        operation: "exists",
        args: [],
      },
      async (command) => {
        if (command.action === "accept") return receipt;
        assert.equal(command.action, "renew");
        if (beats.length === 0 || elapsed() - beats.at(-1)! > 10000)
          beats.push(elapsed());
        if (beats.length > 1) throw Error("offline");
        return receipt;
      },
      async (_, signal) => delay(180000, null, { signal }),
      AbortSignal.timeout(150000),
    ),
  );
  const stop = elapsed();
  console.log(
    JSON.stringify({
      renewals: beats,
      stop,
      afterLastSuccess: stop - beats[0]!,
    }),
  );
  assert.ok(
    Math.abs(stop - beats[0]! - (receipt.remainingMs - receipt.marginMs)) <
      1000,
  );
}
function p95(samples: number[]) {
  return +samples
    .sort((a, b) => a - b)
    [Math.ceil(samples.length * 0.95) - 1]!.toFixed(2);
}
// Isolate admission time from model execution. The measured queue uses
// the real scheduler role, two global slots and immediate fixture retirement.
async function backlog(
  db: pg.Pool,
  org: string,
  actor: string,
  ids: Set<string>,
) {
  const { claimNextFairJob } =
    await import("../../server/domains/implementations/scheduler");
  await db.query(
    `INSERT INTO public.forgia_implementation_job(id,organization_id,project_id,implementation_id,owner_id,kind,deadline_at)
 SELECT gen_random_uuid(),$1,$2,gen_random_uuid(),$3,'initial',now()+interval '10 minutes' FROM generate_series(1,40)`,
    [org, randomUUID(), actor],
  );
  const samples: number[] = [];
  const start = performance.now();
  for (let i = 0; i < 20; i++) {
    const batch = [];
    const targets = new Set<string>();
    for (let slot = 0; slot < 2; slot++) {
      const before = performance.now();
      const job = await claimNextFairJob();
      samples.push(performance.now() - before);
      assert.ok(job && ids.has(job.runner_id));
      batch.push(job.id);
      targets.add(job.runner_id);
    }
    assert.equal(targets.size, Math.min(ids.size, 2));
    await db.query(
      "UPDATE public.forgia_implementation_job SET state='completed',lease_token=NULL,lease_expires_at=NULL WHERE id=ANY($1::uuid[])",
      [batch],
    );
  }
  return {
    backlogMs: Math.round(performance.now() - start),
    claim95: p95(samples),
  };
}
async function benchmarkRunners(db: pg.Pool) {
  const dir = await mkdtemp(join(tmpdir(), "bench-"));
  const host = "127.0.0.1",
    mode = "self-hosted";
  const ca = await authority(dir, host);
  const server = await listenRunner({ ca, mode, host, port: 0 });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const endpoint = {
    ca: ca.ca,
    origins: ["https://" + host + ":" + address.port],
  };
  const actor = "fixture-admin",
    org = "00000000-0000-4000-8000-000000000001";
  const enroll = client(endpoint, () => undefined);
  async function register() {
    const keys = generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
    const invite = await manage(
      actor,
      org,
      { action: "invite", name: "sim", installation: false },
      mode,
      ca.ca,
    );
    assert.ok("token" in invite);
    const result = (await enroll(
      { action: "enroll", token: invite.token, publicKey: keys.publicKey },
      AbortSignal.timeout(8000),
    )) as { id: string; certificate: string };
    await manage(
      actor,
      org,
      { action: "authorize", runnerId: result.id, enabled: true },
      mode,
      ca.ca,
    );
    return {
      id: result.id,
      send: client(endpoint, () => ({
        key: keys.privateKey,
        cert: result.certificate,
      })),
    };
  }
  const stop = partition(dir);
  try {
    for (const n of [1, 10, 100, 1000]) {
      const nodes = [];
      for (let i = 0; i < n; i += 10)
        nodes.push(
          ...(await Promise.all(
            Array.from({ length: Math.min(10, n - i) }, register),
          )),
        );
      const batch = performance.now();
      const capacity = { implementation: 2, interview: 3 };
      const samples = [];
      for (let i = 0; i < n; i += 32)
        samples.push(
          ...(await Promise.all(
            nodes.slice(i, i + 32).map(async (node) => {
              const start = performance.now();
              await node.send(
                { action: "heartbeat", capacity, available: true },
                AbortSignal.timeout(8000),
              );
              return performance.now() - start;
            }),
          )),
        );
      const drainMs = performance.now() - batch;
      const cancel = new AbortController();
      const polls = [];
      for (let i = 0; i < n; i += 32) {
        for (const node of nodes.slice(i, i + 32)) {
          polls.push(
            node
              .send(
                { action: "pull", active: [], waitMs: 25000, free: capacity },
                cancel.signal,
              )
              .catch((error) => error),
          );
        }
        const until = performance.now() + 6000;
        while (
          server.waiting() < Math.min(i + 32, n) &&
          performance.now() < until
        )
          await delay(5);
        assert.equal(server.waiting(), Math.min(i + 32, n));
      }
      let busy = 0,
        transactions = 0;
      for (let i = 0; i < 30; i++) {
        const pools = [getRootDatabase(), getSchedulerDatabase()];
        busy = Math.max(
          busy,
          pools.reduce(
            (sum, pool) => sum + pool.totalCount - pool.idleCount,
            0,
          ),
        );
        const query = await db.query(
          "SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND state LIKE 'idle in transaction%'",
        );
        transactions = Math.max(transactions, query.rowCount ?? 0);
        await delay(20);
      }
      assert.equal(transactions, 0);
      assert.ok(busy <= 1);
      const queue = await backlog(
        db,
        org,
        actor,
        new Set(nodes.map((n) => n.id)),
      );
      const revocations = [];
      for (const node of nodes.slice(0, 20)) {
        const start = performance.now();
        await manage(
          actor,
          org,
          { action: "revoke", runnerId: node.id },
          mode,
          ca.ca,
        );
        await assert.rejects(
          node.send(
            { action: "heartbeat", capacity, available: true },
            cancel.signal,
          ),
          (e: unknown) => e instanceof Refused && e.status === 403,
        );
        revocations.push(performance.now() - start);
      }
      console.log(
        JSON.stringify({
          n,
          ...queue,
          parked: server.waiting(),
          busy,
          transactions,
          heartbeat95: p95(samples),
          drainMs: Math.round(drainMs),
          revoke95: p95(revocations),
          rssMiB: Math.round(process.memoryUsage.rss() / 1048576),
        }),
      );
      cancel.abort();
      await Promise.all(polls);
      await db.query(
        "DELETE FROM public.forgia_runner_binding WHERE organization_id=$1",
        [org],
      );
    }
    await stop;
  } finally {
    server.close();
    server.closeAllConnections();
    await rm(dir, { recursive: true, force: true });
  }
}

await cluster(async ({ web, scheduler, run }) => {
  Object.assign(process.env, {
    DATABASE_URL: web,
    FORGIA_DB_SCHEDULER_PASSWORD: scheduler,
    BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
    FORGIA_BOOTSTRAP_TOKEN: randomBytes(32).toString("hex"),
  });
  try {
    await run(async (db: pg.Pool) => {
      await db.query(
        `UPDATE public."user" SET "twoFactorEnabled"=true WHERE id='fixture-admin'`,
      );
      await benchmarkRunners(db);
    });
  } finally {
    await closeDatabases();
  }
});
