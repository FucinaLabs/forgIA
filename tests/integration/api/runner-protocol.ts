import assert from "node:assert/strict";
import { promisify } from "node:util";
import { spawn, execFile } from "node:child_process";
import { once } from "node:events";
import { randomUUID, generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { request } from "node:https";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import type pg from "pg";
import { client, Refused, type Credentials } from "../../../runner/transport";
import { connect, load, save } from "../../../runner/identity";
import { runnerEvents } from "../../../server/domains/runners/history";
import { runnerSettings } from "../../../server/domains/runners/config";
import { authority } from "../../../server/domains/runners/authority";
import { listenRunner } from "../../../server/domains/runners/server";
import {
  manage,
  provisionBootstrap,
} from "../../../server/domains/runners/registry";
import {
  recoverExpiredLeases,
  claimNextFairJob,
  executeClaimedJob,
} from "../../../server/domains/implementations/scheduler";
import { deliverySchema } from "../../../shared/schemas/runner";

const org = process.env.TEST_ORG_ID!,
  actor = process.env.TEST_ADMIN_ID!;
const beat = {
  action: "heartbeat",
  available: true,
  capacity: { interview: 3, implementation: 2 },
} as const;
const mode = "self-hosted";
function pair() {
  return generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
}
const refused = (status: number) => (error: unknown) =>
  error instanceof Refused && error.status === status;

async function registrations(
  db: pg.Pool,
  ca: string,
  origins: string[],
  dir: string,
) {
  const other = randomUUID();
  await db.query(
    "INSERT INTO public.forgia_organization(id,schema_name,schema_version,migration_state) SELECT $1,$2,schema_version,migration_state FROM public.forgia_organization WHERE id=$3",
    [other, "organization_" + other.replaceAll("-", ""), org],
  );
  const invite = {
    action: "invite",
    name: "fixture",
    installation: false,
  } as const;
  const grant = await manage(actor, other, invite, mode, ca);
  assert.ok("token" in grant);
  const signal = AbortSignal.timeout(20000);
  const send = client({ ca, origins }, () => undefined);
  await assert.rejects(send(beat, signal), refused(403));
  const keys = [pair(), pair()];
  const redeem = (index: number) =>
    send(
      {
        action: "enroll",
        token: grant.token,
        publicKey: keys[index]!.publicKey,
      },
      signal,
    );
  const results = await Promise.allSettled([redeem(0), redeem(1)]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const selected = results.findIndex((r) => r.status === "fulfilled");
  const enrolled = (await redeem(selected)) as {
    id: string;
    certificate: string;
  };
  assert.equal(enrolled.id, grant.runnerId);
  const old = client({ ca, origins }, () => ({
    cert: enrolled.certificate,
    key: keys[selected]!.privateKey,
  }));
  const authorize = {
    action: "authorize",
    runnerId: enrolled.id,
    enabled: true,
  } as const;
  await assert.rejects(manage(actor, org, authorize, mode, ca));
  await manage(actor, other, authorize, mode, ca);
  await old(beat, signal);
  await assert.rejects(redeem(selected), refused(403));
  const replacement = pair();
  const rotation = {
    action: "rotate",
    publicKey: replacement.publicKey,
  } as const;
  const next = (await old(rotation, signal)) as { certificate: string };
  assert.deepEqual(await old(rotation, signal), next);
  const current = client({ ca, origins: origins.slice(1) }, () => ({
    cert: next.certificate,
    key: replacement.privateKey,
  }));
  await assert.rejects(current(beat, signal), refused(403));
  for (let i = 0; i < 2; i++) await current({ action: "activate" }, signal);
  await assert.rejects(old(beat, signal), refused(403));
  await current(beat, signal);
  await db.query(
    "UPDATE public.forgia_runner SET expires_at=now() WHERE id=$1",
    [enrolled.id],
  );
  await assert.rejects(current(beat, signal), refused(403));
  await assert.rejects(
    manage(actor, org, { ...invite, installation: true }, "cloud", ca),
  );
  await Promise.all(
    origins.map((origin) => provisionBootstrap(dir, ca, origin)),
  );
  const bootstrap = (await load(join(dir, "bootstrap.json"))) as {
    token: string;
  };
  assert.ok(bootstrap.token);
  assert.equal(
    (await db.query("SELECT id FROM public.forgia_runner WHERE bootstrap"))
      .rowCount,
    1,
  );
  await db.query("DELETE FROM public.forgia_organization WHERE id=$1", [other]);
}

async function startAdapter(path: string) {
  const worker = spawn(
    process.execPath,
    ["--permission", "tests/fixtures/execution-runner.mjs"],
    { env: {}, stdio: ["pipe", "pipe", "inherit"] },
  );
  const replies = createInterface({ input: worker.stdout })[
    Symbol.asyncIterator
  ]();
  const first = Promise.withResolvers<string>();
  const proceed = Promise.withResolvers<void>();
  const second = Promise.withResolvers<string>();
  const finishSecond = Promise.withResolvers<void>();
  let primary: string | undefined;
  let probe = true;
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    const { jobId, exchangeId, operation, args } = deliverySchema.parse(
      JSON.parse(body),
    );
    primary ??= jobId;
    if (primary !== jobId) {
      assert.equal(operation, "exists");
      second.resolve(exchangeId);
      await finishSecond.promise;
      res.end(JSON.stringify({ value: { present: false, rules: [] } }) + "\n");
      return;
    }
    first.resolve(exchangeId);
    await proceed.promise;
    worker.stdin.write(JSON.stringify({ method: operation, args }) + "\n");
    const reply = await replies.next();
    assert.ok(!reply.done);
    res.write(
      JSON.stringify({
        event: { type: "stage", stage: probe ? "probe" : operation },
      }) + "\n",
    );
    probe = false;
    res.end(
      JSON.stringify({
        value:
          operation === "exists"
            ? { present: JSON.parse(reply.value).value, rules: [] }
            : (JSON.parse(reply.value).value ?? null),
      }) + "\n",
    );
  });
  server.listen(path);
  await once(server, "listening");
  return {
    first: first.promise,
    second: second.promise,
    finishSecond: finishSecond.resolve,
    proceed: proceed.resolve,
    close() {
      proceed.resolve();
      finishSecond.resolve();
      worker.stdin.end();
      server.close();
      server.closeAllConnections();
    },
  };
}

async function waitOnline(db: pg.Pool, id: string) {
  for (let i = 0; i < 100; i++) {
    if (
      (
        await db.query(
          "SELECT id FROM public.forgia_runner WHERE id=$1 AND available",
          [id],
        )
      ).rowCount
    )
      return;
    await delay(50);
  }
  assert.fail("runner offline");
}

async function schedule(command = "--claim") {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", process.argv[1]!, command],
    {
      timeout: 18000,
      env: {
        ...process.env,
        FORGIA_IMPL_WORKERS: "4",
        FORGIA_IMPL_MAX_CONCURRENT_PER_USER: "4",
        FORGIA_IMPL_MAX_CONCURRENT_PER_ORG: "4",
        FORGIA_IMPL_MAX_CONCURRENT_PER_PROJECT: "4",
      },
    },
  );
  return stdout.trim();
}
export async function verifyRunnerProtocol(
  db: pg.Pool,
  create: () => Promise<{ impl: string; workspace: string; job: string }>,
) {
  assert.throws(() => runnerSettings({ FORGIA_RUNNER_LEASE_SECONDS: "50" }));
  const dir = await mkdtemp(join(tmpdir(), "protocol-"));
  const host = "127.0.0.1";
  const ca = await authority(dir, host);
  const listen = async () => listenRunner({ ca, mode, host, port: 0 });
  const replicas = await Promise.all([listen(), listen()]);
  const origins = replicas.map((replica) => {
    const addr = replica.address();
    assert.ok(addr && typeof addr !== "string");
    return "https://" + host + ":" + addr.port;
  });
  const path = join(dir, "adapter.sock");
  const adapter = await startAdapter(path);
  let daemon: ReturnType<typeof spawn> | undefined;
  try {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      request(
        origins[0] + "/v2/runner",
        { method: "POST", ca: ca.ca },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      )
        .on("error", reject)
        .end();
    });
    assert.equal(status, 426);
    await registrations(db, ca.ca, origins, dir);
    const nodes = await Promise.all(
      ["a", "b"].map(async (name) => {
        const node = await manage(
          actor,
          org,
          { action: "invite", name, installation: false },
          mode,
          ca.ca,
        );
        assert.ok("token" in node);
        await manage(
          actor,
          org,
          { action: "authorize", runnerId: node.runnerId, enabled: true },
          mode,
          ca.ca,
        );
        return node;
      }),
    );
    const [primary, standby] = nodes;
    const fixture = await create();
    await rename(fixture.workspace, fixture.workspace + "-detached");
    assert.equal(await claimNextFairJob(), null);
    const state = join(dir, "state");
    await mkdir(state);
    const setup = join(dir, "node.json");
    await save(setup, { origins, ca: ca.ca, token: primary!.token });
    daemon = spawn(
      process.execPath,
      [
        "runner/forgia-runner.ts",
        "--state",
        state,
        "--bootstrap",
        setup,
        "--executor",
        path,
        "--implementation",
        "2",
      ],
      {
        env: process.env.FORGIA_COVERAGE_DIR
          ? {
              FORGIA_COVERAGE_DIR: process.env.FORGIA_COVERAGE_DIR,
              NODE_OPTIONS:
                "--import=" +
                new URL(
                  "../../../scripts/instrumentation/snapshot.mjs",
                  import.meta.url,
                ).href,
            }
          : {},
        stdio: "inherit",
      },
    );
    await waitOnline(db, primary!.runnerId);
    const { current } = (await load(join(state, "identity.json"))) as {
      current: Credentials;
    };
    const peer = client({ ca: ca.ca, origins: origins.slice(1) }, () => ({
      cert: current.cert,
      key: current.key,
    }));
    const job = await claimNextFairJob();
    assert.equal(job?.runner_id, primary!.runnerId);
    assert.equal(job?.id, fixture.job);
    const done = executeClaimedJob(job!);
    const exchangeId = await Promise.race([
      adapter.first,
      done.then(() => assert.fail("no dispatch")),
      delay(10000, null, { ref: false }),
    ]);
    assert.ok(exchangeId, "delivery timeout");
    const concurrent = await create();
    const run = schedule("--execute");
    const secondId = await Promise.race([
      adapter.second,
      run.then(() => assert.fail("missing concurrent delivery")),
      delay(9000, null, { ref: false }),
    ]);
    assert.ok(secondId);
    const queued = await create();
    assert.equal(await schedule(), "", "both implementation slots occupied");
    const signal = AbortSignal.timeout(30000);
    const receipt = {
      action: "complete",
      exchangeId: secondId,
      position: 0,
      result: { ok: true, value: { present: false, rules: [] } },
    } as const;
    assert.deepEqual(await peer(receipt, signal), { accepted: true });
    await run;
    assert.deepEqual(await peer(receipt, signal), { accepted: true });
    await assert.rejects(
      peer({ ...receipt, result: { ok: false } }, signal),
      refused(409),
    );
    adapter.finishSecond();
    assert.equal(
      (
        await db.query(
          "SELECT workspace_runner_id FROM forgia_implementation WHERE id=$1",
          [concurrent.impl],
        )
      ).rows[0].workspace_runner_id,
      primary!.runnerId,
    );

    await manage(
      actor,
      org,
      { action: "drain", runnerId: primary!.runnerId, draining: true },
      mode,
      ca.ca,
    );
    assert.equal(await schedule(), "", "draining forbids new assignments");
    const standbyDir = join(dir, "standby");
    await mkdir(standbyDir);
    await save(setup, { origins, ca: ca.ca, token: standby!.token });
    const alternate = await connect(standbyDir, setup, signal);
    await alternate.send(
      { ...beat, capacity: { interview: 10, implementation: 0 } },
      signal,
    );
    assert.equal(
      await schedule(),
      "",
      "interactive slots cannot run implementations",
    );
    await alternate.send(beat, signal);
    assert.equal(await schedule(), queued.job);
    await assert.rejects(
      alternate.send({ action: "accept", exchangeId }, signal),
      refused(409),
    );
    const owner = async () =>
      (
        await db.query(
          "SELECT runner_id,state FROM public.forgia_implementation_job WHERE id=$1",
          [queued.job],
        )
      ).rows[0];
    assert.equal((await owner()).runner_id, alternate.id);
    // Loss of scheduler and runner with a live lease. Recovery keeps affinity.
    await db.query(
      "UPDATE public.forgia_runner_binding SET live_until=now() WHERE runner_id=$1",
      [alternate.id],
    );
    await db.query(
      "UPDATE public.forgia_implementation_job SET lease_expires_at=now() WHERE id=$1",
      [queued.job],
    );
    await recoverExpiredLeases();
    assert.deepEqual(await owner(), {
      runner_id: alternate.id,
      state: "queued",
    });
    await db.query(
      "UPDATE public.forgia_implementation_job SET retry_after=NULL WHERE id=$1",
      [queued.job],
    );
    assert.equal(await schedule(), "");
    await alternate.rotate(true);
    await alternate.send(beat, signal);
    assert.equal(await schedule(), queued.job);
    await db.query(
      "UPDATE public.forgia_implementation_job SET cancel_requested=true,lease_expires_at=now() WHERE id=$1",
      [queued.job],
    );
    await recoverExpiredLeases();
    const event = {
      action: "event",
      exchangeId,
      position: 1,
      event: { type: "stage", stage: "probe" },
    } as const;
    await assert.rejects(peer({ ...event, position: 2 }, signal), refused(409));
    await peer(event, signal);
    replicas[0]!.close();
    replicas[0]!.closeAllConnections();
    await peer(event, signal);
    await assert.rejects(
      peer({ ...event, event: { type: "text" } }, signal),
      refused(409),
    );
    const initial = await runnerEvents(db, org, fixture.impl, actor)();
    assert.equal(initial.length, 1);
    assert.deepEqual(
      await runnerEvents(db, org, fixture.impl, randomUUID())(),
      [],
    );
    adapter.proceed();
    await done;
    const row = (
      await db.query(
        "SELECT state,workspace_runner_id,last_error_code FROM forgia_implementation WHERE id=$1",
        [fixture.impl],
      )
    ).rows[0];
    assert.equal(row.state, "ready_for_review", JSON.stringify(row));
    assert.equal(row.workspace_runner_id, primary!.runnerId);
    const tail = await runnerEvents(
      db,
      org,
      fixture.impl,
      actor,
      initial[0]!.cursor,
    )();
    assert.ok(tail.length);
    await assert.rejects(
      peer({ action: "renew", exchangeId }, signal),
      refused(409),
    );
    const closed = once(daemon, "close");
    daemon.kill();
    await closed;
    await manage(
      actor,
      org,
      { action: "revoke", runnerId: primary!.runnerId },
      mode,
      ca.ca,
    );
    await assert.rejects(peer(beat, signal), refused(403));
    await manage(
      actor,
      org,
      { action: "revoke", runnerId: standby!.runnerId },
      mode,
      ca.ca,
    );
    console.log(
      "runner protocol v1: mTLS, drain, replay, failover and fencing passed",
    );
  } finally {
    adapter.close();
    daemon?.kill();
    for (const replica of replicas) {
      replica.close();
      replica.closeAllConnections();
    }
    await db.query(
      "DELETE FROM public.forgia_runner_binding WHERE organization_id=$1",
      [org],
    );
  }
}
