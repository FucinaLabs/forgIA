import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { invoke } from "../../gateway/connector";
import { registrar } from "../../gateway/registrar";
import { makeKey, sign, resolveBinding } from "../../gateway/proofs";
import { gateway, localTarget } from "../../gateway/service";
import { sealCredential, verifyReceipt } from "../../gateway/browser";
import { custody } from "../../gateway/storage";
import {
  connectorManifest,
  type ConnectorManifest,
} from "../../shared/schemas/connector";
import type { Intent, Binding } from "../../shared/schemas/gateway";

const id = randomUUID;
async function identity() {
  const issuer = await makeKey(),
    person = await makeKey();
  const grant: Binding = {
    v: 1,
    domain: id(),
    organization: id(),
    gateway: id(),
    epoch: 1,
    signing: person.public,
    transport: (await makeKey()).public,
    expires: Date.now() + 600000,
  };
  const approval = {
    admin: "operator",
    organization: grant.organization,
    scope: grant.domain,
    mfa: true,
    verifiedAt: Date.now(),
    allowReplacement: false,
  };
  const service = registrar(":memory:", issuer.key, issuer.public);
  const request = service.begin(approval, "register", grant);
  const proof = await sign(person.key, "forgia-registration", request);
  await service.approve(approval, request, proof);
  return { issuer, person, service, approval, grant, request, proof };
}
test("independent directory requires MFA, one-time possession, continuity or explicit replacement", async (t) => {
  const { service, grant, person, approval, request, proof } = await identity();
  t.after(() => service.close());
  await assert.rejects(service.approve(approval, request, proof));
  assert.throws(() =>
    service.begin({ ...approval, mfa: false }, "register", grant),
  );
  assert.throws(() =>
    service.begin({ ...approval, verifiedAt: 0 }, "rotate", grant),
  );
  const next = await makeKey();
  const second = {
    ...grant,
    epoch: 2,
    signing: next.public,
    transport: (await makeKey()).public,
  };
  assert.throws(() => service.begin(approval, "replace", second));
  assert.throws(() =>
    service.begin({ ...approval, organization: id() }, "rotate", second),
  );
  const rotate = service.begin(approval, "rotate", second);
  const signature = await sign(next.key, "forgia-registration", rotate);
  await assert.rejects(service.approve(approval, rotate, signature));
  await service.approve(
    approval,
    rotate,
    signature,
    await sign(person.key, "forgia-continuity", rotate),
  );
  assert.deepEqual(
    await resolveBinding(service.directory(), grant.domain),
    second,
  );
  service.revoke(approval, grant.domain);
  await assert.rejects(resolveBinding(service.directory(), grant.domain));
  const replacement = {
    ...grant,
    epoch: 4,
    organization: id(),
    gateway: id(),
    transport: (await makeKey()).public,
  };
  const privileged = { ...approval, allowReplacement: true };
  assert.throws(() => service.begin(privileged, "replace", replacement));
  const recycled = service.begin(privileged, "replace", {
    ...replacement,
    organization: grant.organization,
  });
  await assert.rejects(
    service.approve(
      privileged,
      recycled,
      await sign(person.key, "forgia-registration", recycled),
    ),
  );
  await assert.rejects(resolveBinding(service.directory(), grant.domain));
  const fresh = await makeKey();
  const replace = service.begin(privileged, "replace", {
    ...replacement,
    signing: fresh.public,
    organization: grant.organization,
  });
  await service.approve(
    privileged,
    replace,
    await sign(fresh.key, "forgia-registration", replace),
  );
  assert.equal(
    (await resolveBinding(service.directory(), grant.domain)).epoch,
    4,
  );
});
const limits = {
  maxBytes: 1024,
  timeoutMs: 1000,
  perMinute: 30,
  concurrency: 2,
};
function descriptor(
  kind: string,
  flow: "unary" | "duplex" | "event",
  name: string,
): ConnectorManifest {
  return {
    kind,
    version: 1,
    protocol: 1,
    subject: "personal",
    authentication: "api-key",
    operations: [
      {
        flow,
        name,
        effect: "read",
        retry: "safe",
        limits,
        residency: "customer",
      },
    ],
  };
}
test("directory lookup, duplex sensor and asynchronous alarms share one typed contract", async () => {
  const context = {
    organization: id(),
    actor: id(),
    domain: id(),
    connection: id(),
    requestId: id(),
    revision: 1,
    signal: new AbortController().signal,
    destination: "local",
  };
  const policies = new Set(["local"]);
  const samples = [
    ["directory", "unary", "lookup"],
    ["sensor", "duplex", "sample"],
    ["alarm", "event", "receive"],
  ] as const;
  for (const [kind, flow, name] of samples) {
    const spec = descriptor(kind, flow, name);
    const input = z.strictObject({ id: z.int().positive() });
    const output = z.object({ value: z.string() });
    async function* frames() {
      yield { id: 1 };
      if (flow === "duplex") yield { id: 2 };
    }
    const operation = {
      input,
      output,
      async *execute(items: AsyncIterable<{ id: number }>) {
        if (flow === "event") {
          yield { value: "warning" };
          return;
        }
        for await (const row of items)
          yield { value: String(row.id), private: "hidden" };
      },
    };
    const run = (target: string, signal = context.signal) =>
      Array.fromAsync(
        invoke(spec, policies, name, operation, frames(), {
          ...context,
          destination: target,
          signal,
        }),
      );
    assert.deepEqual(
      await run("local"),
      flow === "event"
        ? [{ value: "warning" }]
        : flow === "duplex"
          ? [{ value: "1" }, { value: "2" }]
          : [{ value: "1" }],
    );
    await assert.rejects(run("https://untrusted.invalid"));
    await assert.rejects(run("local", AbortSignal.abort()), {
      message: "cancelled",
    });
    const op = spec.operations[0]!;
    op.limits = { ...limits, maxBytes: 1 };
    await assert.rejects(run("local"), { message: "limited" });
    op.limits = limits;
    operation.execute = async function* () {
      yield { value: "ok" };
      throw Error("secret-echo");
    };
    await assert.rejects(run("local"), { message: "unavailable" });
    assert.equal(
      connectorManifest.safeParse({ ...spec, protocol: 2 }).success,
      false,
    );
  }
});
test("custody binds the complete request, rejects stale writes and replays only the exact durable receipt", async (t) => {
  const { grant, service, person } = await identity();
  const trust = service.directory();
  service.close();
  const vault = custody(":memory:", grant, randomBytes(32));
  await vault.initialize();
  let checks = 0;
  const provider = localTarget(
    "workshop",
    {},
    {
      manifest: descriptor("sensor", "unary", "lookup"),
      config: z.strictObject({}),
      credential: z.string(),
      async verify(_, value) {
        checks++;
        return value === "test-only";
      },
    },
  );
  const broker = gateway(grant, person.key, vault, [provider]);
  t.after(() => {
    broker.close();
    vault.close();
  });
  const { epoch, domain, gateway: node, organization, v } = grant;
  const intent: Intent = {
    epoch,
    domain,
    gateway: node,
    organization,
    v,
    connector: "sensor",
    version: 1,
    actor: "alice",
    destination: "workshop",
    requestId: id(),
    revision: 0,
    connection: id(),
    operation: "put",
  };
  const prepare = { action: "prepare", intent };
  const expired = { ...intent, requestId: id() };
  const oldOffer = await broker.handle({ ...prepare, intent: expired });
  const oldEnvelope = await sealCredential(
    trust,
    expired,
    oldOffer,
    "test-only",
  );
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 300001 });
  try {
    await assert.rejects(sealCredential(trust, expired, oldOffer, "test-only"));
    assert.equal(
      await broker.handle({
        action: "submit",
        intent: expired,
        envelope: oldEnvelope,
      }),
      "rejected",
    );
  } finally {
    t.mock.timers.reset();
  }
  const altered = { ...intent, requestId: id() };
  const allowed = await broker.handle({ ...prepare, intent: altered });
  const original = await sealCredential(trust, altered, allowed, "test-only");
  const parts = original.split(".");
  parts[3] = (parts[3]!.startsWith("a") ? "b" : "a") + parts[3]!.slice(1);
  assert.equal(
    await broker.handle({
      action: "submit",
      intent: altered,
      envelope: parts.join("."),
    }),
    "rejected",
  );
  assert.equal(
    await broker.handle({
      action: "submit",
      intent: altered,
      envelope: original,
    }),
    "rejected",
  );
  assert.equal(checks, 0);
  const offer = await broker.handle(prepare);
  await assert.rejects(
    sealCredential(
      { ...trust, root: (await makeKey()).public },
      intent,
      offer,
      "test-only",
    ),
  );
  assert.notEqual(offer, "rejected");
  const envelope = await sealCredential(trust, intent, offer, "test-only");
  for (const mutation of [
    { actor: "bob" },
    { requestId: id() },
    { revision: 1 },
    { epoch: 2 },
    { organization: id() },
    { connection: id() },
    { gateway: id() },
    { domain: id() },
    { destination: "away" },
    { operation: "revoke" as const },
    { connector: "other" },
    { version: 2 },
  ]) {
    const other = { ...intent, ...mutation };
    await assert.rejects(sealCredential(trust, other, offer, "test-only"));
    assert.equal(
      await broker.handle({ action: "submit", intent: other, envelope }),
      "rejected",
    );
  }
  const command = { action: "submit", intent, envelope };
  const receipt = await broker.handle(command);
  const recovery = randomBytes(32);
  const snapshot = await vault.backup(recovery);
  assert.ok(!snapshot.archive.includes("test-only"));
  const restored = custody(":memory:", grant, randomBytes(32));
  t.after(() => restored.close());
  await assert.rejects(
    restored.restore(snapshot.archive, randomBytes(32), vault.head()),
  );
  await restored.restore(snapshot.archive, recovery, vault.head());
  await restored.rotate(randomBytes(32));
  const recovered = gateway(grant, person.key, restored, [provider]);
  t.after(() => recovered.close());
  assert.equal(await recovered.handle(command), receipt);
  assert.equal((await verifyReceipt(trust, intent, receipt)).revision, 1);
  assert.equal(await broker.handle(command), receipt);
  assert.equal(
    await broker.handle({ ...command, envelope: envelope + "A" }),
    "rejected",
  );
  assert.equal(checks, 1);
  assert.equal(
    await recovered.validateStored({ ...intent, revision: 1 }),
    true,
  );
  assert.equal(
    await recovered.validateStored({ ...intent, actor: "bob", revision: 1 }),
    false,
  );
  assert.equal(checks, 2);
  assert.equal(await broker.handle(prepare), "rejected");
  assert.equal(
    await broker.handle({
      ...prepare,
      intent: { ...intent, actor: "bob", revision: 1 },
    }),
    "rejected",
  );
  const revoke = {
    ...intent,
    requestId: id(),
    operation: "revoke" as const,
    revision: 1,
  };
  const next = await broker.handle({ ...prepare, intent: revoke });
  const deleted = await broker.handle({
    ...command,
    intent: revoke,
    envelope: await sealCredential(trust, revoke, next, null),
  });
  assert.equal((await verifyReceipt(trust, revoke, deleted)).status, "revoked");
  assert.equal((await vault.inspect(intent)).active, false);
  const stale = custody(":memory:", grant, randomBytes(32));
  t.after(() => stale.close());
  await assert.rejects(stale.restore(snapshot.archive, recovery, vault.head()));
  assert.equal(await broker.validateStored({ ...intent, revision: 2 }), false);
  assert.equal(await broker.handle(command), "rejected");
});

test("file custody survives rekey and rejects previous keys, another domain and rollback", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "custody-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "store.db");
  const owner = { organization: id(), domain: id() };
  const original = randomBytes(32),
    next = randomBytes(32),
    recovery = randomBytes(32);
  const first = custody(file, owner, original);
  await first.initialize();
  const stale = await first.backup(recovery);
  const current = await first.rotate(next);
  first.close();
  for (const [scope, key] of [
    [owner, original],
    [{ ...owner, domain: id() }, next],
    [{ ...owner, organization: id() }, next],
  ] as const) {
    const denied = custody(file, scope, key);
    try {
      await assert.rejects(denied.authenticate());
    } finally {
      denied.close();
    }
  }
  const second = custody(file, owner, next);
  await second.authenticate();
  const backup = await second.backup(recovery);
  second.close();
  const target = join(root, "replacement.db"),
    replacement = randomBytes(32);
  const restore = custody(target, owner, replacement);
  await assert.rejects(restore.restore(stale.archive, recovery, current));
  const head = await restore.restore(backup.archive, recovery, current);
  await assert.rejects(restore.restore(backup.archive, recovery, current));
  restore.close();
  const reopened = custody(target, owner, replacement);
  try {
    await reopened.authenticate();
    assert.equal(reopened.head(), head);
  } finally {
    reopened.close();
  }
});
