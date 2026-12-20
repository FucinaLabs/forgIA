import pg from "pg";
import { getContext } from "unctx";
import type { H3Event } from "h3";
import { getConfig } from "./config";

let pool: pg.Pool | undefined;
let lockPool: pg.Pool | undefined;

function createPool(
  scope: "installation" | "organization" | "lock",
  options: pg.PoolConfig,
) {
  const instance = new pg.Pool({
    connectionString: getConfig().databaseUrl,
    ...options,
  });
  // pg adds the client to idle pool errors. Never serialize the error or
  // write through a database-backed logger during a connection outage.
  const reported = new WeakSet<pg.Client>();
  function disconnected(client: pg.Client) {
    if (reported.has(client)) return;
    reported.add(client);
    console.warn(
      JSON.stringify({ event: "database-connection-lost", pool: scope }),
    );
  }
  instance.on("error", (_error, client) => disconnected(client));
  // Checked-out clients emit their own errors between queries. The driver
  // still rejects in-flight work and discards the broken connection.
  instance.on("connect", (client) => {
    client.on("error", () => disconnected(client));
  });
  return instance;
}

export function getRootDatabase() {
  return (pool ??= createPool("installation", {
    options: "-c search_path=public",
    max: 10,
  }));
}

const companyPools = new Map<string, { pool: pg.Pool; lastUsedAt: number }>();
export function getOrganizationDatabase(id: string, schema: string) {
  if (!/^organization_[a-z0-9_]+$/.test(schema) || !/^[a-f0-9-]{36}$/.test(id))
    throw new Error("Invalid company database scope");
  let entry = companyPools.get(id);
  if (!entry) {
    entry = {
      pool: createPool("organization", {
        max: 5,
        idleTimeoutMillis: 30000,
        options: `-c search_path=${schema}${schema === "organization_default" ? ",public" : ""} -c forgia.organization_id=${id}`,
      }),
      lastUsedAt: Date.now(),
    };
    companyPools.set(id, entry);
  } else {
    entry.lastUsedAt = Date.now();
  }
  return entry.pool;
}

export async function evictIdleOrganizationPools(
  maxIdleMs = 30 * 60 * 1000,
): Promise<number> {
  const cutoff = Date.now() - maxIdleMs;
  const victims: pg.Pool[] = [];
  for (const [id, entry] of companyPools) {
    if (
      entry.lastUsedAt < cutoff &&
      entry.pool.totalCount === entry.pool.idleCount &&
      entry.pool.waitingCount === 0
    ) {
      companyPools.delete(id);
      victims.push(entry.pool);
    }
  }
  await Promise.all(victims.map((value) => value.end().catch(() => undefined)));
  return victims.length;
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
  return (lockPool ??= createPool("lock", {
    options: "-c search_path=public",
    max: 2,
  }));
}

export async function closeDatabases() {
  await Promise.all([
    pool?.end(),
    lockPool?.end(),
    ...[...companyPools.values()].map((value) => value.pool.end()),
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
