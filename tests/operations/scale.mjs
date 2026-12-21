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
  const schemaFor = (id) =>
    id === tenantIds[0]
      ? "organization_default"
      : "organization_" + id.replaceAll("-", "");
  const historicalRows = (id) => (tenantIds.indexOf(id) < 4 ? 5000 : 100);
  const mixedLoad = async (count) => {
    const action = "scale.write." + count;
    const plans = Array.from({ length: 500 }, (_, i) => {
      const index = i % 5 === 0 ? 4 + (Math.floor(i / 5) % (count - 4)) : i % 4;
      return { id: tenantIds[index], hot: index < 4, i };
    });
    const hot = [],
      others = [];
    const totalMs = await measure(() =>
      parallel(plans, 24, async ({ id, hot: popular, i }) => {
        const db = database(id, replicas[Math.floor(i / 4) % 2]);
        const audit = '"' + schemaFor(id) + '".forgia_audit';
        const elapsed = await measure(async () => {
          const key = id + ":" + i;
          const write = await db.query(
            "INSERT INTO " +
              audit +
              "(actor_id,action,target_id) VALUES('fixture-admin',$1,$2) RETURNING id",
            [action, key],
          );
          const page = await db.query(
            "SELECT target_id FROM " +
              audit +
              " WHERE action=$1 AND id<=$2 ORDER BY id DESC LIMIT 10",
            [action, write.rows[0].id],
          );
          assert.equal(page.rows[0].target_id, key);
          assert.ok(page.rows.every((r) => r.target_id.startsWith(id + ":")));
        });
        (popular ? hot : others).push(elapsed);
      }),
    );
    assert.equal(hot.length, 400);
    assert.equal(others.length, 100);
    const touched = [...new Set(plans.map((p) => p.id))];
    const verify = async () =>
      parallel(touched, 12, async (id) => {
        const result = await database(id, replicas[0]).query(
          "SELECT count(*) FILTER(WHERE action=$1)::int AS written,count(*) FILTER(WHERE action='scale.history')::int AS history FROM \"" +
            schemaFor(id) +
            '".forgia_audit',
          [action],
        );
        assert.deepEqual(result.rows[0], {
          written: plans.filter((p) => p.id === id).length,
          history: historicalRows(id),
        });
      });
    await verify();
    return {
      verify,
      metrics: {
        totalMs,
        active: touched.length,
        history: tenantIds.reduce((s, id) => s + historicalRows(id), 0),
        hot: stats(hot),
        others: stats(others),
      },
    };
  };
  try {
    for (const count of [100, 500, 1000]) {
      const newIds = Array.from({ length: count - tenantIds.length }, () =>
        randomUUID(),
      );
      const preparationMs = await measure(() =>
        parallel(newIds, 4, (id) => provision(app, id)),
      );
      const fresh = tenantIds.length === 1 ? [...tenantIds, ...newIds] : newIds;
      tenantIds.push(...newIds);
      await run((db) =>
        parallel(fresh, 4, (id) =>
          db.query(
            `INSERT INTO "${schemaFor(id)}".forgia_audit(action,target_id,created_at)
          SELECT 'scale.history',$1||':'||n,now()-make_interval(days=>1+n%365)
          FROM generate_series(1,$2::integer) n`,
            [id, historicalRows(id)],
          ),
        ),
      );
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
      const skew = await mixedLoad(count);
      const due = tenantIds.slice(0, 4);
      const pending = [];
      await run(async (db) => {
        await db.query(
          "INSERT INTO public.forgia_recovery_due SELECT id,gen_random_uuid(),true,now()-interval '1 hour' FROM unnest($1::uuid[]) id CROSS JOIN generate_series(1,10)",
          [due],
        );
        try {
          for (let i = 0; i < 20; i++)
            pending.push(
              await measure(async () =>
                assert.deepEqual(
                  (await recoveryTargets(db)).map((r) => r.id),
                  [...due].sort(),
                ),
              ),
            );
        } finally {
          await db.query(
            "DELETE FROM public.forgia_recovery_due WHERE organization_id=ANY($1::uuid[])",
            [due],
          );
        }
        assert.deepEqual(await recoveryTargets(db), []);
      });
      for (const replica of replicas) {
        assert.equal(replica.stats().rejected, 0);
        await replica.evict(0);
      }
      // Recreate a pre-index installation in this disposable cluster only.
      await run(async (db) =>
        parallel(tenantIds, 4, async (id) => {
          const scope = schemaFor(id);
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
      await skew.verify();
      for (const replica of replicas) {
        assert.equal(replica.stats().rejected, 0);
        await replica.evict(0);
      }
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
          pendingMs: stats(pending),
          skew: skew.metrics,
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
