import { ConnectionBudget } from "./connection-budget";
import { tenantLogin } from "./tenant-login";
import pg from "pg";
import { getContext } from "unctx";
import type { H3Event } from "h3";
import { getConfig } from "./config";

let pool: pg.Pool | undefined;
let lockPool: pg.Pool | undefined;

type ConnectionResolver = (base: string, tenant: string | null) => string;
let resolveLogin: ConnectionResolver = (base, tenant) => {
  const url = new URL(base);
  if (url.username !== "forgia_app" || !url.password)
    throw new Error("Restricted database role required");
  const { user, password } =
    tenant === null
      ? {
          user: "forgia_scheduler",
          password: process.env.FORGIA_DB_SCHEDULER_PASSWORD,
        }
      : tenantLogin(tenant, decodeURIComponent(url.password));
  if (!password) throw new Error("Database password missing");
  url.username = user;
  url.password = password;
  return url.href;
};
export function configureConnectionResolver(resolve: ConnectionResolver) {
  if (pool || scheduler) throw new Error("Database already initialized");
  resolveLogin = resolve;
}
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
    connectionString: resolveLogin(getConfig().databaseUrl, null),
    max: 3,
    options: "-c search_path=public",
  }));
}
// Endpoints come only from trusted configuration, never from registry text or HTTP.
function databaseEndpoint(key: string, local: string) {
  if (key !== "local") throw new Error("Unknown database destination");
  return local;
}
function scopedDatabase(
  id: string,
  schema: string,
  budget: ConnectionBudget,
  key = "local",
) {
  if (!/^organization_[a-z0-9_]+$/.test(schema) || !/^[a-f0-9-]{36}$/.test(id))
    throw new Error("Invalid company database scope");
  return budget.scope(key + ":" + id + ":" + schema, () =>
    createPool("organization", {
      connectionString: resolveLogin(
        databaseEndpoint(key, getConfig().databaseUrl),
        id,
      ),
      max: 1,
      application_name: "forgia:" + id,
      idleTimeoutMillis: 30000,
      options: `-c search_path=${schema} -c forgia.organization_id=${id}`,
    }),
  );
}
export function getOrganizationDatabase(
  id: string,
  schema: string,
  key = "local",
) {
  return scopedDatabase(id, schema, organizations, key);
}
export function getSchedulerOrganization(
  id: string,
  schema: string,
  key = "local",
) {
  return scopedDatabase(id, schema, background, key);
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
export function reportDatabaseUsage() {
  for (const [source, budget] of [
    ["web", organizations],
    ["background", background],
  ] as const) {
    for (const { key, ...values } of budget.drainUsage()) {
      const [destination, organizationId] = key.split(":");
      console.info(
        JSON.stringify({
          event: "database-usage",
          source,
          destination,
          organizationId,
          ...values,
        }),
      );
    }
  }
}
export function getDatabase() {
  const event = getContext<{ event: H3Event }>("nitro-app").tryUse()?.event;
  const company = event?.context.organization;
  if (!company) throw new Error("Missing organization database context");
  return getOrganizationDatabase(
    company.id,
    company.schema_name,
    (company as { database_key?: string }).database_key,
  );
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
      "SELECT current_setting('forgia.organization_id') AS id",
    )
  ).rows[0];
  if (!row?.id) throw new Error("Missing organization id");
  return row.id;
}

// Global account changes and tenant membership must commit atomically.
export async function identityTransaction<T>(
  id: string,
  work: (db: pg.PoolClient) => Promise<T>,
) {
  return transaction(async (client) => {
    const scope = await client.query(
      "SELECT set_config('search_path',quote_ident(schema_name),true),set_config('forgia.organization_id',id::text,true) FROM public.forgia_serving_organization WHERE id=$1",
      [id],
    );
    if (scope.rowCount !== 1) throw new Error("Unknown organization");
    return work(client);
  }, getRootDatabase());
}
