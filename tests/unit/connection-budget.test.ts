import assert from "node:assert/strict";
import { test } from "node:test";
import type pg from "pg";
import { ConnectionBudget } from "../../server/lib/connection-budget.ts";

test("physical slots remain bounded across tenants, waiters time out and failures release capacity", async () => {
  const budget = new ConnectionBudget(2, 25, 1);
  let live = 0,
    peak = 0;
  const pool = (id: string) =>
    budget.scope(id, () => {
      peak = Math.max(peak, ++live);
      return {
        totalCount: 1,
        end: async () => {
          live--;
        },
        connect: async () => {
          if (id === "broken") throw new Error("offline");
          return { release() {}, database: id };
        },
      } as unknown as pg.Pool;
    });
  const a = await pool("a").connect(),
    b = await pool("b").connect();
  const waiting = pool("c").connect();
  await assert.rejects(pool("d").connect(), /unavailable/);
  await assert.rejects(waiting, /timeout/);
  a.release();
  await assert.rejects(pool("broken").connect(), /offline/);
  const c = await pool("c").connect();
  assert.equal(c.database, "c");
  assert.equal(peak, 2);
  assert.equal(budget.stats().rejected, 2);
  const usage = budget.drainUsage();
  assert.equal(usage.find((row) => row.key === "a")?.checkouts, 1);
  assert.equal(usage.find((row) => row.key === "broken")?.failures, 1);
  assert.equal(usage.find((row) => row.key === "c")?.failures, 1);
  assert.deepEqual(budget.drainUsage(), []);
  b.release();
  c.release();
  assert.equal(await budget.evict(0), 2);
  assert.equal(live, 0);
  await budget.close();
});

test("tenant credential resolution errors do not poison the waiting queue", async () => {
  const budget = new ConnectionBudget(1, 100, 1);
  const scope = budget.scope("a", () => {
    throw new Error("Missing credentials");
  });
  await assert.rejects(scope.connect(), /Missing credentials/);
  assert.equal(budget.stats().waiting, 0);
  await assert.rejects(scope.connect(), /Missing credentials/);
  await budget.close();
});
