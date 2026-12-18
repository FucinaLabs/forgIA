import pg from "pg";
import { getContext } from "unctx";
import type { H3Event } from "h3";
import { getConfig } from "./config";

let pool: pg.Pool | undefined;
let lockPool: pg.Pool | undefined;

export function getRootDatabase() {
  return (pool ??= new pg.Pool({
    connectionString: getConfig().databaseUrl,
    options: "-c search_path=public",
    max: 10,
  }));
}

const companyPools = new Map<string, pg.Pool>();
export function getOrganizationDatabase(id: string, schema: string) {
  if (!/^organization_[a-z0-9_]+$/.test(schema) || !/^[a-f0-9-]{36}$/.test(id))
    throw new Error("Invalid company database scope");
  let database = companyPools.get(id);
  if (!database) {
    database = new pg.Pool({
      connectionString: getConfig().databaseUrl,
      max: 5,
      idleTimeoutMillis: 30000,
      options: `-c search_path=${schema}${schema === "organization_default" ? ",public" : ""} -c forgia.organization_id=${id}`,
    });
    companyPools.set(id, database);
  }
  return database;
}
export function getDatabase() {
  const event = getContext<{ event: H3Event }>("nitro-app").tryUse()?.event;
  if (!event) return getRootDatabase();
  const company = event.context.organization;
  if (!company) return getRootDatabase(); // Auth, bootstrap and installation administration.
  return getOrganizationDatabase(company.id, company.schema_name);
}

export function getLockDatabase() {
  // Waiting for an advisory lock must not exhaust connections needed by the auth adapter.
  return (lockPool ??= new pg.Pool({
    connectionString: getConfig().databaseUrl,
    options: "-c search_path=public",
    max: 2,
  }));
}

export async function closeDatabases() {
  await Promise.all([
    pool?.end(),
    lockPool?.end(),
    ...[...companyPools.values()].map((value) => value.end()),
  ]);
}

export async function transaction<T>(
  work: (client: pg.PoolClient) => Promise<T>,
  database = getDatabase(),
): Promise<T> {
  const client = await database.connect();
  let broken = false;
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {
      broken = true;
    });
    throw error;
  } finally {
    client.release(broken);
  }
}
export async function currentOrganizationId(
  db: Pick<pg.PoolClient, "query">,
): Promise<string> {
  const row = (
    await db.query<{ id: string }>(
      "SELECT coalesce(nullif(current_setting('forgia.organization_id',true),''),'00000000-0000-4000-8000-000000000001') AS id",
    )
  ).rows[0];
  return row?.id || "00000000-0000-4000-8000-000000000001";
}
