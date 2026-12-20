import { ConnectionBudget } from "./connection-budget";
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
    connectionTimeoutMillis: 5000,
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
    max: 8,
  }));
}

const organizations = new ConnectionBudget(
  Number(process.env.FORGIA_DB_ORG_CONNECTIONS ?? 30),
);
const background = new ConnectionBudget(3);
let scheduler: pg.Pool | undefined;
export function getSchedulerDatabase() {
  return (scheduler ??= createPool("installation", {
    max: 3,
    options: "-c search_path=public",
  }));
}
function scopedDatabase(id: string, schema: string, budget: ConnectionBudget) {
  if (!/^organization_[a-z0-9_]+$/.test(schema) || !/^[a-f0-9-]{36}$/.test(id))
    throw new Error("Invalid company database scope");
  return budget.scope(id + ":" + schema, () =>
    createPool("organization", {
      max: 1,
      application_name: "forgia:" + id,
      idleTimeoutMillis: 30000,
      options: `-c search_path=${schema}${schema === "organization_default" ? ",public" : ""} -c forgia.organization_id=${id}`,
    }),
  );
}
export function getOrganizationDatabase(id: string, schema: string) {
  return scopedDatabase(id, schema, organizations);
}
export function getSchedulerOrganization(id: string, schema: string) {
  return scopedDatabase(id, schema, background);
}
export async function evictIdleOrganizationPools(maxIdleMs = 30000) {
  const counts = await Promise.all([
    organizations.evict(maxIdleMs),
    background.evict(maxIdleMs),
  ]);
  console.info(
    JSON.stringify({
      event: "database-budget",
      organizations: organizations.stats(),
      background: background.stats(),
    }),
  );
  return counts[0] + counts[1];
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
    scheduler?.end(),
    organizations.close(),
    background.close(),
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
