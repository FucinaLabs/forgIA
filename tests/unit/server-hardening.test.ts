import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import type pg from "pg";
import { transaction } from "../../server/lib/database";
import { resolveTurnAttachments } from "../../server/domains/interviews/attachments";
import { aiRuntime } from "../../server/domains/ai/transport";
import { decryptValue, encryptValue } from "../../server/lib/encryption";
import { jiraCredential } from "../../server/domains/ticketing/jira-credentials";

test("transaction preserves the original work error and destroys broken connections on rollback failure", async () => {
  const releasedWith: unknown[] = [];
  const fakePool = {
    async connect() {
      return {
        async query(sql: string) {
          if (sql === "ROLLBACK") throw new Error("socket closed");
          return { rows: [] };
        },
        release(err?: unknown) {
          releasedWith.push(err);
        },
      };
    },
  } as unknown as pg.Pool;

  await assert.rejects(
    transaction(async () => {
      throw new Error("primary-domain-failure");
    }, fakePool),
    /primary-domain-failure/,
  );
  assert.deepEqual(releasedWith, [true]);
});

test("resolveTurnAttachments returns text documents without fetching", async () => {
  const result = await resolveTurnAttachments([
    {
      id: "1",
      kind: "text",
      name: "spec.txt",
      mimeType: "text/plain",
      url: null,
      content: null,
      textContent: "Specifica di test",
    },
  ]);
  assert.equal(result?.documents.length, 1);
  assert.equal(result?.documents[0]?.content, "Specifica di test");
});

test("aiRuntime redacts nested OAuth access and refresh credentials in diagnostic logs", async (t) => {
  const require = createRequire(resolve(process.cwd(), "package.json"));
  const pgMod = require("pg") as { Pool: { prototype: { query: unknown } } };
  const originalQuery = pgMod.Pool.prototype.query;
  const originalFetch = globalThis.fetch;
  const previousEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
    FORGIA_BOOTSTRAP_TOKEN: process.env.FORGIA_BOOTSTRAP_TOKEN,
    FORGIA_PI_COORDINATOR_URL: process.env.FORGIA_PI_COORDINATOR_URL,
    FORGIA_PI_TOKEN_FILE: process.env.FORGIA_PI_TOKEN_FILE,
  };
  const dir = await mkdtemp(join(tmpdir(), "forgia-ai-diag-"));
  const tokenFile = join(dir, "token");
  await writeFile(tokenFile, "fixture-runtime-token-".repeat(3));
  const writes: unknown[][] = [];
  process.env.DATABASE_URL = "postgresql://unused.test/unused";
  process.env.BETTER_AUTH_SECRET = "x".repeat(32);
  process.env.FORGIA_BOOTSTRAP_TOKEN = "x".repeat(32);
  process.env.FORGIA_PI_COORDINATOR_URL = "http://runtime.test:4319";
  process.env.FORGIA_PI_TOKEN_FILE = tokenFile;

  pgMod.Pool.prototype.query = (_sql: string, params: unknown[]) => {
    writes.push(params);
    return Promise.resolve({ rows: [] });
  };
  globalThis.fetch = async () => {
    throw new Error(
      "upstream rejected opaque-oauth-access-secret and opaque-oauth-refresh-secret",
    );
  };
  t.after(async () => {
    pgMod.Pool.prototype.query = originalQuery;
    globalThis.fetch = originalFetch;
    for (const [k, v] of Object.entries(previousEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(dir, { recursive: true, force: true });
  });

  await assert.rejects(
    aiRuntime({
      action: "resolve",
      provider: "openai-codex",
      credential: {
        type: "oauth",
        access: "opaque-oauth-access-secret",
        refresh: "opaque-oauth-refresh-secret",
        expires: 0,
      },
    }),
  );
  await new Promise((done) => setImmediate(done));
  const entry = writes.find((item) => item[2] === "ai-connection-failed");
  assert.ok(entry);
  const decoded = decryptValue(
    entry[3] as Buffer,
    "diagnostic",
    "installation",
  );
  assert.ok(!decoded.includes("opaque-oauth-access-secret"));
  assert.ok(!decoded.includes("opaque-oauth-refresh-secret"));
});

test("jiraCredential refreshes OAuth token in an independent committed transaction", async (t) => {
  const require = createRequire(resolve(process.cwd(), "package.json"));
  const pgMod = require("pg") as { Pool: { prototype: { connect: unknown } } };
  const originalConnect = pgMod.Pool.prototype.connect;
  const originalFetch = globalThis.fetch;
  const previousEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
    FORGIA_BOOTSTRAP_TOKEN: process.env.FORGIA_BOOTSTRAP_TOKEN,
    FORGIA_URL: process.env.FORGIA_URL,
    FORGIA_JIRA_CLIENT_ID: process.env.FORGIA_JIRA_CLIENT_ID,
    FORGIA_JIRA_CLIENT_SECRET: process.env.FORGIA_JIRA_CLIENT_SECRET,
  };
  process.env.DATABASE_URL = "postgresql://unused.test/unused";
  process.env.BETTER_AUTH_SECRET = "x".repeat(32);
  process.env.FORGIA_BOOTSTRAP_TOKEN = "x".repeat(32);
  process.env.FORGIA_URL = "http://localhost:3000";
  process.env.FORGIA_JIRA_CLIENT_ID = "jira-client-id";
  process.env.FORGIA_JIRA_CLIENT_SECRET = "jira-client-secret";

  const systemId = "00000000-0000-4000-8000-000000000101";
  const connectionId = "00000000-0000-4000-8000-000000000102";
  const cloudId = "00000000-0000-4000-8000-000000000103";
  const actor = "user-1";
  let storedKey = encryptValue(
    JSON.stringify({
      connectionId,
      access: "old-access",
      refresh: "old-refresh",
      expiresAt: Date.now() - 10_000,
      cloudId,
    }),
    "ticketing-key",
    `${systemId}:${actor}`,
  );
  const outerQueries: string[] = [];
  const refreshQueries: string[] = [];
  const outerDb = {
    async query(sql: string) {
      outerQueries.push(sql);
      return { rows: [{ key: storedKey }] };
    },
  } as unknown as pg.PoolClient;

  pgMod.Pool.prototype.connect = async () => ({
    async query(sql: string, params?: unknown[]) {
      refreshQueries.push(sql);
      if (sql.startsWith("SELECT key_encrypted"))
        return { rows: [{ key: storedKey }] };
      if (sql.startsWith("UPDATE forgia_ticketing_credential"))
        storedKey = params?.[2] as Buffer;
      return { rows: [] };
    },
    release() {},
  });
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        access_token: "new-access",
        refresh_token: "new-refresh",
        expires_in: 3600,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  t.after(() => {
    pgMod.Pool.prototype.connect = originalConnect;
    globalThis.fetch = originalFetch;
    for (const [k, v] of Object.entries(previousEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const resolved = await jiraCredential(outerDb, actor, systemId);
  assert.equal(resolved.key, "new-access");
  assert.ok(
    !outerQueries.some((q) => q.includes("UPDATE") || q.includes("FOR UPDATE")),
  );
  assert.ok(refreshQueries.includes("BEGIN"));
  assert.ok(refreshQueries.includes("COMMIT"));
  assert.ok(
    refreshQueries.some((q) =>
      q.includes("UPDATE forgia_ticketing_credential"),
    ),
  );
});
