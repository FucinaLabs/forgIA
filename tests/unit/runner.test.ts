import test from "node:test";
import {
  streamImplementationEvents,
  emitImplementationEvent,
} from "../../server/domains/implementations/events";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { deliverySchema, nodeCommand } from "../../shared/schemas/runner";
import { executeDelivery } from "../../runner/worker";
import { load, save } from "../../runner/identity";
import { Refused, client } from "../../runner/transport";
import { runnerSettings } from "../../server/domains/runners/config";

const grant = {
  remainingMs: 90000,
  marginMs: 10000,
  renewMs: 20000,
  cursor: 0,
};
function fixture() {
  const scope = {
    organizationId: randomUUID(),
    projectId: randomUUID(),
    implementationId: randomUUID(),
  };
  return deliverySchema.parse({
    ...grant,
    ...scope,
    runnerId: randomUUID(),
    exchangeId: randomUUID(),
    jobId: randomUUID(),
    attempt: 1,
    kind: "implementation",
    operation: "exists",
    args: [
      {
        ...scope,
        repositoryId: randomUUID(),
        resourceId: null,
        generation: null,
      },
    ],
  });
}
test("a runner refuses authority or paths smuggled into an assignment", () => {
  const value = fixture();
  for (const mutation of [
    { organizationId: randomUUID() },
    { kind: "interview" },
    { leaseToken: randomUUID() },
    { args: [{ ...(value.args[0] as object), path: "/tmp/local" }] },
    { operation: "push" },
  ])
    assert.equal(
      deliverySchema.safeParse({ ...value, ...mutation }).success,
      false,
    );
  assert.equal(
    nodeCommand.safeParse({
      action: "heartbeat",
      capacity: { implementation: -1, interview: 1 },
      available: true,
    }).success,
    false,
  );
  for (const origin of [
    "http://localhost",
    "https://user@example.com",
    "https://example.com/redirect",
  ])
    assert.throws(() =>
      client({ ca: "a".repeat(128), origins: [origin] }, () => undefined),
    );
  assert.equal(runnerSettings({}).lease, 90);
  assert.throws(() => runnerSettings({ FORGIA_RUNNER_LEASE_SECONDS: "50" }));
});

test("interrupted workers never repeat uncertain effects and replay only the saved receipt", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "journal-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const job = fixture();
  const file = join(dir, job.exchangeId + ".json");
  const signal = AbortSignal.timeout(5000);
  const receipts: unknown[] = [];
  let calls = 0;
  const execute = async () => {
    calls++;
    return true;
  };
  await assert.rejects(
    executeDelivery(
      dir,
      job,
      async (command) => {
        if (command.action === "accept") return grant;
        receipts.push(command);
        throw new Refused(409);
      },
      execute,
      signal,
    ),
  );
  assert.deepEqual(await load(file), receipts[0]);
  await executeDelivery(
    dir,
    job,
    async (command) => {
      if (command.action === "accept") return grant;
      receipts.push(command);
      return { accepted: true };
    },
    execute,
    signal,
  );
  assert.equal(calls, 1);
  assert.deepEqual(receipts[1], receipts[0]);
  assert.equal(await load(file), undefined);
  await save(file, { started: true });
  await executeDelivery(
    dir,
    job,
    async (command) => {
      if (command.action === "accept") return grant;
      assert.equal(command.action, "complete");
      assert.equal(command.result.ok, false);
      return { accepted: true };
    },
    execute,
    signal,
  );
  assert.equal(calls, 1);
});
test("a lost event ACK is retried at the same position, without a second execution", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "retry-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const events: unknown[] = [];
  await executeDelivery(
    dir,
    fixture(),
    async (command) => {
      if (command.action === "event") {
        events.push(command);
        if (events.length === 1) throw Error("lost ACK");
      } else if (command.action === "complete") {
        assert.equal(command.position, 1);
        return { accepted: true };
      }
      return grant;
    },
    async (_, __, publish) => {
      await publish({ type: "stage", stage: "one" });
      return true;
    },
    AbortSignal.timeout(5000),
  );
  assert.equal(events.length, 2);
  assert.deepEqual(events[0], events[1]);
});
test("missed renewals abort local IPC before expiry and prevent completion", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "stop-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let renewed = false,
    completed = false,
    aborted = false;
  await assert.rejects(
    executeDelivery(
      dir,
      fixture(),
      async (command) => {
        if (command.action === "accept")
          return { ...grant, remainingMs: 600, marginMs: 250, renewMs: 50 };
        if (command.action === "renew") renewed = true;
        if (command.action === "complete") completed = true;
        throw Error("offline");
      },
      async (_, signal) => {
        try {
          await delay(2000, undefined, { signal });
        } finally {
          aborted = signal.aborted;
        }
      },
      AbortSignal.timeout(4000),
    ),
  );
  assert.ok(renewed && aborted && !completed);
});

test(
  "a second replica replays authorized progress and closes on the persisted terminal state",
  { timeout: 3000 },
  async () => {
    const { organizationId, implementationId } = fixture();
    const sent: unknown[] = [];
    let reading = true;
    let replayed = false;
    await streamImplementationEvents({
      organizationId,
      implementationId,
      readSnapshot: async () => ({
        state: "running",
        current_phase: "coder",
        cycle_count: 1,
      }),
      authorize: async () =>
        reading ? true : { type: "state", state: "ready_for_review" },
      replay: async () => {
        if (reading || replayed) return [];
        replayed = true;
        return [
          { payload: { type: "stage", stage: "finished" }, cursor: "42" },
        ];
      },
      onClose: () => {
        reading = false;
        emitImplementationEvent(organizationId, implementationId, {
          type: "checkpoint",
        });
        return () => {};
      },
      send: (payload, cursor) => sent.push([payload, cursor]),
      end: () => {},
    });
    assert.deepEqual(sent[1], [{ type: "stage", stage: "finished" }, "42"]);
    assert.deepEqual(sent.at(-1), [
      { type: "state", state: "ready_for_review" },
      undefined,
    ]);
  },
);
