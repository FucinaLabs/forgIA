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
import { createHash } from "node:crypto";
import { configureOrganizationMigrations } from "../server/domains/organizations/schema.ts";
import { loginVerifier } from "../server/lib/tenant-login.ts";

const secret = process.env.FORGIA_DB_APP_PASSWORD;
if (!secret) throw new Error("Missing tenant credential key");
const sql = await readFile(
  new URL("./privileges.sql", import.meta.url),
  "utf8",
);
const { version, business } = configureOrganizationMigrations(scripts);
const blueprint = business.map(({ name, sql }) => ({
  name,
  sql,
  checksum: createHash("sha256").update(sql).digest("hex"),
}));
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  options: "-c role=forgia_owner -c search_path=public",
  max: 2,
  connectionTimeoutMillis: 10000,
});
try {
  await upgradeDatabase(
    pool,
    scripts,
    async (client) => {
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          "INSERT INTO forgia_private.blueprint VALUES(true,$1,$2) ON CONFLICT(id) DO UPDATE SET version=excluded.version,scripts=excluded.scripts",
          [version, JSON.stringify(blueprint)],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    },
    async (client, id) => {
      const result = await client.query(
        "SELECT 1 FROM pg_roles WHERE rolname='forgia_org_'||replace($1::text,'-','')",
        [id],
      );
      await client.query("SELECT forgia_private.grant_tenant($1,$2)", [
        id,
        result.rowCount ? null : loginVerifier(id, secret),
      ]);
    },
    true,
  );
} finally {
  await pool.end();
}
