import { randomUUID, randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import pg from "pg";
import { cluster, provision, appSecret } from "./cluster.mjs";
import { recoveryTargets } from "../../server/lib/periodic.ts";
import { ConnectionBudget } from "../../server/lib/connection-budget.ts";
import { tenantLogin } from "../../server/lib/tenant-login.ts";

import { listOrganizations } from "../../server/domains/organizations/service.ts";
import { closeDatabases } from "../../server/lib/database.ts";

async function parallel(items, concurrency, work) {
  const iterator = items.values();
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      for (const entry of iterator) await work(entry);
    }),
  );
}
const measure = async (work) => {
  const start = performance.now();
  await work();
  return Math.round(performance.now() - start);
};
const stats = (values) => {
  values.sort((a, b) => a - b);
  return {
    p50: Math.round(values[Math.ceil(values.length * 0.5) - 1]),
    p95: Math.round(values[Math.ceil(values.length * 0.95) - 1]),
  };
};
await cluster(async ({ web, run, migrate }) => {
  Object.assign(process.env, {
    DATABASE_URL: web,
    BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
    FORGIA_BOOTSTRAP_TOKEN: randomBytes(32).toString("hex"),
  });
  await run((db) => db.query("CREATE EXTENSION pg_stat_statements"));
  const calls = () =>
    run(async (db) =>
      Number(
        (
          await db.query(
            "SELECT coalesce(sum(calls),0) AS calls FROM pg_stat_statements WHERE userid=(SELECT oid FROM pg_roles WHERE rolname='forgia_app') AND toplevel",
          )
        ).rows[0].calls,
      ),
    );
  const tenantIds = ["00000000-0000-4000-8000-000000000001"];
  const app = new pg.Pool({ connectionString: web, max: 4 });
  const replicas = [new ConnectionBudget(12), new ConnectionBudget(12)];
  const database = (id, replica) => {
    const url = new URL(web);
    const auth = tenantLogin(id, appSecret);
    url.username = auth.user;
    url.password = auth.password;
    return replica.scope(
      id,
      () =>
        new pg.Pool({
          connectionString: url.href,
          application_name: "tenant-benchmark",
          max: 1,
          connectionTimeoutMillis: 5000,
        }),
    );
  };
  try {
    for (const count of [100, 500, 1000]) {
      const newIds = Array.from({ length: count - tenantIds.length }, () =>
        randomUUID(),
      );
      const preparationMs = await measure(() =>
        parallel(newIds, 4, (id) => provision(app, id)),
      );
      tenantIds.push(...newIds);
      const directoryMs = [];
      const before = await calls();
      for (let i = 0; i < 20; i++)
        directoryMs.push(
          await measure(async () =>
            assert.equal(
              (await listOrganizations("fixture-admin")).length,
              count,
            ),
          ),
        );
      const directoryQueries = (await calls()) - before;
      assert.equal(directoryQueries, directoryMs.length);
      const recoveryMs = [];
      await run(async (db) => {
        for (let i = 0; i < 20; i++)
          recoveryMs.push(
            await measure(async () =>
              assert.deepEqual(await recoveryTargets(db), []),
            ),
          );
      });
      let peak = 0;
      const latency = [];
      const workloadMs = await measure(() =>
        run(async (db) => {
          await parallel(
            tenantIds.entries().toArray(),
            48,
            async ([index, id]) => {
              const replica = replicas[index % 2];
              latency.push(
                await measure(async () => {
                  const tenant = database(id, replica);
                  const { rows } = await tenant.query(
                    "SELECT public.forgia_tenant_id() AS id, pg_sleep(0.005)",
                  );
                  assert.equal(rows[0].id, id);
                }),
              );
              if (index % 20 === 0) {
                const n = (
                  await db.query(
                    "SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name='tenant-benchmark'",
                  )
                ).rows[0].n;
                peak = Math.max(peak, n);
                assert.ok(n <= 24, "physical connections exceeded budget");
              }
            },
          );
        }),
      );
      for (const replica of replicas) {
        assert.equal(replica.stats().rejected, 0);
        await replica.evict(0);
      }
      // Recreate a pre-index installation in this disposable cluster only.
      await run(async (db) =>
        parallel(tenantIds, 4, async (id) => {
          const scope =
            id === tenantIds[0]
              ? "organization_default"
              : "organization_" + id.replaceAll("-", "");
          await db.query(`BEGIN;DROP INDEX "${scope}".forgia_implementation_recovery_idx;
 DELETE FROM "${scope}".forgia_migration WHERE name='067_implementation_recovery_index.sql';COMMIT`);
        }),
      );
      const upgradeMs = await measure(migrate);
      const indexes = await run(
        async (db) =>
          (
            await db.query(
              "SELECT count(*)::int AS n FROM pg_class WHERE relname='forgia_implementation_recovery_idx' AND relkind='i'",
            )
          ).rows[0].n,
      );
      assert.equal(indexes, count);
      const metrics = await run(
        async (db) =>
          (
            await db.query(
              "SELECT count(*)::int AS ready, pg_database_size(current_database())::bigint AS bytes FROM public.forgia_organization WHERE migration_state='ready'",
            )
          ).rows[0],
      );
      assert.equal(metrics.ready, count);
      console.log(
        JSON.stringify({
          count,
          created: newIds.length,
          preparationMs,
          directoryQueries,
          directoryMs: stats(directoryMs),
          recoveryMs: stats(recoveryMs),
          workloadMs,
          requestMs: stats(latency),
          peak,
          upgradeMs,
          indexes,
          ...metrics,
        }),
      );
    }
    const schema = "organization_" + tenantIds[500].replaceAll("-", "");
    await run(async (db) => {
      const stamp = (
        await db.query(
          `SELECT checksum FROM ${schema}.forgia_migration WHERE name='067_implementation_recovery_index.sql'`,
        )
      ).rows[0].checksum;
      await db.query(
        `UPDATE ${schema}.forgia_migration SET checksum='fault' WHERE name='067_implementation_recovery_index.sql'`,
      );
      migrate();
      assert.deepEqual(
        (
          await db.query(
            "SELECT schema_name FROM public.forgia_organization WHERE migration_state<>'ready'",
          )
        ).rows,
        [{ schema_name: schema }],
      );
      await db.query(
        `UPDATE ${schema}.forgia_migration SET checksum=$1 WHERE name='067_implementation_recovery_index.sql'`,
        [stamp],
      );
      const resumeMs = await measure(migrate);
      assert.equal(
        (
          await db.query(
            "SELECT count(*)::int AS n FROM public.forgia_organization WHERE migration_state='ready'",
          )
        ).rows[0].n,
        1000,
      );
      console.log(JSON.stringify({ recovered: 1000, resumeMs }));
    });
  } finally {
    await Promise.all([
      app.end(),
      closeDatabases(),
      ...replicas.map((r) => r.close()),
    ]);
  }
}, true);
