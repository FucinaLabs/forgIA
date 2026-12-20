import { createHash } from "node:crypto";
import type pg from "pg";

export async function migrate(
  database: pg.Pool,
  migrations: { name: string; sql: string }[],
) {
  const client = await database.connect();
  let broken = false;
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(50481500)");
    await applyScripts(client, migrations);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {
      broken = true;
    });
    throw error;
  } finally {
    client.release(broken);
  }
}

export async function applyScripts(
  client: pg.PoolClient,
  migrations: { name: string; sql: string }[],
) {
  await client.query(
    "CREATE TABLE IF NOT EXISTS forgia_migration (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())",
  );
  const sorted = [...migrations].sort((a, b) => a.name.localeCompare(b.name));
  const recorded = new Map(
    (
      await client.query<{ name: string; checksum: string }>(
        "SELECT name,checksum FROM forgia_migration",
      )
    ).rows.map((r) => [r.name, r.checksum]),
  );
  const expected = new Set(sorted.map(({ name }) => name));
  for (const name of recorded.keys()) {
    if (!expected.has(name))
      throw new Error("Database contains migrations unknown to this release");
  }
  for (const migration of sorted) {
    const checksum = createHash("sha256").update(migration.sql).digest("hex");
    if (recorded.has(migration.name)) {
      if (recorded.get(migration.name) !== checksum)
        throw new Error(
          `Migrazione modificata dopo l'applicazione: ${migration.name}`,
        );
      continue;
    }
    await client.query(migration.sql);
    await client.query(
      "INSERT INTO forgia_migration (name, checksum) VALUES ($1, $2)",
      [migration.name, checksum],
    );
  }
}
