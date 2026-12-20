import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { closeDatabases } from "../../server/lib/database.ts";
import { watchLease } from "../../server/domains/implementations/lease-watch.ts";

test(
  "a dropped PostgreSQL connection interrupts the attempt without treating it as cancellation",
  { timeout: 5000 },
  async (t) => {
    const offline = createServer((socket) => socket.destroy());
    offline.listen(0, "127.0.0.1");
    await once(offline, "listening");
    const address = offline.address();
    assert.ok(address && typeof address !== "string");
    process.env.FORGIA_DB_SCHEDULER_PASSWORD = "fixture";
    process.env.DATABASE_URL =
      "postgresql://forgia_app:fixture@127.0.0.1:" +
      address.port +
      "/forgia_queue_test";
    process.env.BETTER_AUTH_SECRET = "auth-lease-fixture-00000000000000000000";
    process.env.FORGIA_BOOTSTRAP_TOKEN =
      "bootstrap-lease-fixture-00000000000000000000";
    const lease = {
      id: randomUUID(),
      organization_id: randomUUID(),
      implementation_id: randomUUID(),
      project_id: randomUUID(),
      owner_id: "fixture",
      lease_token: randomUUID(),
    };
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const watcher = watchLease(lease, new Date(Date.now() + 90000));
    try {
      const disconnected = once(offline, "connection");
      const interrupted = once(watcher.signal, "abort");
      t.mock.timers.tick(20000);
      await disconnected;
      await interrupted;
      assert.equal(watcher.signal.reason.reason, "database-unavailable");
    } finally {
      watcher.stop();
      t.mock.timers.reset();
      offline.close();
      await closeDatabases();
    }
  },
);
