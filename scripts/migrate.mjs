import { readdir, readFile } from "node:fs/promises";
import pg from "pg";
import { upgradeDatabase } from "../server/lib/upgrade.ts";
const dir = new URL("../server/database/migrations/", import.meta.url);
const scripts = await Promise.all(
  (await readdir(dir))
    .filter((n) => n.endsWith(".sql"))
    .map(async (name) => ({
      name,
      sql: await readFile(new URL(name, dir), "utf8"),
    })),
);
if (!process.env.DATABASE_URL) throw new Error("Missing migration URL");
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 2,
  connectionTimeoutMillis: 10000,
});
try {
  await upgradeDatabase(pool, scripts);
} finally {
  await pool.end();
}
