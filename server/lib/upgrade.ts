import type pg from "pg";
import { migrate, applyScripts } from "./migrations.ts";
import { configureOrganizationMigrations } from "../domains/organizations/schema.ts";

type Script = { name: string; sql: string };
export async function upgradeDatabase(
  pool: pg.Pool,
  scripts: Script[],
  prepare?: (client: pg.PoolClient) => Promise<void>,
  authorize?: (client: pg.PoolClient, id: string) => Promise<void>,
  allowPartial = false,
) {
  const { installation, business, version } =
    configureOrganizationMigrations(scripts);
  const coordinator = await pool.connect();
  try {
    await coordinator.query("SELECT pg_advisory_lock(50481514)");
    await migrate(pool, installation);
    await prepare?.(coordinator);
    await coordinator.query(
      "INSERT INTO public.forgia_release(version) VALUES($1) ON CONFLICT(singleton) DO UPDATE SET version=excluded.version",
      [version],
    );
    await coordinator.query(
      "UPDATE public.forgia_organization SET migration_state='pending' WHERE database_key='local' AND schema_version IS DISTINCT FROM $1",
      [version],
    );
    const { rows } = await coordinator.query<{
      id: string;
      schema_name: string;
    }>(
      "SELECT id,schema_name FROM public.forgia_organization WHERE database_key='local' ORDER BY id",
    );
    const second = await pool.connect();
    let failed = 0;
    try {
      const pending = rows.values();
      async function run(client: pg.PoolClient) {
        for (const org of pending) {
          const started = Date.now();
          await client.query(
            "UPDATE public.forgia_organization SET migration_state='running' WHERE id=$1",
            [org.id],
          );
          try {
            const schema = org.schema_name;
            if (!/^organization_[a-z0-9_]+$/.test(schema) || schema.length > 63)
              throw new Error("Invalid schema");
            await client.query("BEGIN");
            await client.query("SET LOCAL lock_timeout='10s'");
            await client.query(
              "SELECT pg_advisory_xact_lock(hashtextextended($1, 50481514))",
              [schema],
            );
            {
              await client.query(`SET LOCAL search_path TO "${schema}"`);
              await applyScripts(client, business);
              await authorize?.(client, org.id);
            }
            await client.query(
              "UPDATE public.forgia_organization SET migration_state='ready',schema_version=$2,migration_ms=$3 WHERE id=$1",
              [org.id, version, Date.now() - started],
            );
            await client.query("COMMIT");
          } catch (error) {
            await client.query("ROLLBACK");
            await client.query(
              "UPDATE public.forgia_organization SET migration_state='failed',migration_ms=$2 WHERE id=$1",
              [org.id, Date.now() - started],
            );
            failed++;
            console.error(
              "schema-upgrade-failed",
              org.id,
              error instanceof Error && "code" in error
                ? error.code
                : "migration",
            );
          }
        }
      }
      const results = await Promise.allSettled([run(coordinator), run(second)]);
      if (
        results.some((r) => r.status === "rejected") ||
        (failed &&
          (!allowPartial ||
            !(
              await coordinator.query(
                "SELECT 1 FROM public.forgia_serving_organization LIMIT 1",
              )
            ).rowCount))
      )
        throw new Error("Schema upgrade incomplete");
      if (failed) console.warn("schema-upgrade-degraded", failed);
    } finally {
      second.release(true);
    }
  } finally {
    // Session lock is released on disconnect, including on an uncertain COMMIT.
    coordinator.release(true);
  }
}
