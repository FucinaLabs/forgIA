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
    await client.query(
      "CREATE TABLE IF NOT EXISTS forgia_migration (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    const sorted = [...migrations].sort((a, b) => a.name.localeCompare(b.name));
    for (const migration of sorted) {
      const checksum = createHash("sha256").update(migration.sql).digest("hex");
      const previous = await client.query(
        "SELECT checksum FROM forgia_migration WHERE name = $1",
        [migration.name],
      );
      if (previous.rowCount) {
        if (previous.rows[0].checksum !== checksum)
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
