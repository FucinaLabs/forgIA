import { getContext } from "unctx";
import { getDatabase } from "../../server/lib/database";
import assert from "node:assert/strict";
import {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import type pg from "pg";
import { transaction } from "../../server/lib/database";
import { resolveTurnAttachments } from "../../server/domains/interviews/attachments";
import { aiRuntime } from "../../server/domains/ai/transport";
import { decryptValue, encryptValue } from "../../server/lib/encryption";
import { jiraCredential } from "../../server/domains/ticketing/jira-credentials";
import {
  attachmentFilePath,
  deleteEncryptedAttachmentFile,
  readEncryptedAttachmentFile,
  writeEncryptedAttachmentFile,
} from "../../server/domains/interviews/attachment-storage";

// getConfig() is cached for the lifetime of this test file's process.
async function setupFixture() {
  const dir = await mkdtemp(join(tmpdir(), "forgia-hardening-"));
  after(() => rm(dir, { recursive: true, force: true }));
  const tokenFile = join(dir, "token");
  await writeFile(tokenFile, "fixture-runtime-token-".repeat(3));
  const overrides = {
    DATABASE_URL: "postgresql://forgia_app:fixture@unused.test/unused",
    BETTER_AUTH_SECRET: "x".repeat(32),
    FORGIA_BOOTSTRAP_TOKEN: "x".repeat(32),
    FORGIA_URL: "http://localhost:3000",
    FORGIA_JIRA_CLIENT_ID: "jira-client-id",
    FORGIA_JIRA_CLIENT_SECRET: "jira-client-secret",
    FORGIA_PI_COORDINATOR_URL: "http://runtime.test:4319",
    FORGIA_PI_TOKEN_FILE: tokenFile,
    FORGIA_FILES_DIR: dir,
  };
  const previous = Object.fromEntries(
    Object.keys(overrides).map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, overrides);
  after(() => {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  return dir;
}

const dir = await setupFixture();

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
  const writes: unknown[][] = [];

  pgMod.Pool.prototype.query = (_sql: string, params: unknown[]) => {
    writes.push(params);
    return Promise.resolve({ rows: [] });
  };
  globalThis.fetch = async () => {
    throw new Error(
      "upstream rejected opaque-oauth-access-secret and opaque-oauth-refresh-secret",
    );
  };
  t.after(() => {
    pgMod.Pool.prototype.query = originalQuery;
    globalThis.fetch = originalFetch;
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

  // SyntaxError messages can contain fragments of a newly issued credential
  // that was never present in the request and cannot be redacted by value.
  writes.length = 0;
  globalThis.fetch = async () => new Response("fixtureXYZ");
  await assert.rejects(aiRuntime({ action: "poll", id: crypto.randomUUID() }), {
    statusCode: 502,
  });
  await new Promise((done) => setImmediate(done));
  const malformed = writes.find((item) => item[2] === "ai-connection-failed");
  assert.ok(malformed);
  const diagnostic = decryptValue(
    malformed[3] as Buffer,
    "diagnostic",
    "installation",
  );
  assert.ok(!diagnostic.includes("fixtureXYZ"));
  assert.match(diagnostic, /invalid-response/);

  let cancelled = false;
  globalThis.fetch = async () =>
    new Response(
      new ReadableStream({
        cancel() {
          cancelled = true;
        },
      }),
      { status: 503 },
    );
  await assert.rejects(
    aiRuntime({ action: "cancel", id: crypto.randomUUID() }, true),
    { statusCode: 502 },
  );
  assert.equal(cancelled, true);
  await new Promise((done) => setImmediate(done));
  assert.ok(writes.some((item) => item[2] === "ai-cleanup-failed"));
});

test("jiraCredential refreshes OAuth token in an independent committed transaction", async (t) => {
  assert.throws(() => getDatabase(), /Missing organization database context/);
  const context = getContext("nitro-app");
  context.set({
    event: {
      context: {
        organization: {
          id: "00000000-0000-4000-8000-000000000001",
          schema_name: "organization_default",
        },
      },
    },
  });
  t.after(() => context.unset());
  const require = createRequire(resolve(process.cwd(), "package.json"));
  const pgMod = require("pg") as { Pool: { prototype: { connect: unknown } } };
  const originalConnect = pgMod.Pool.prototype.connect;
  const originalFetch = globalThis.fetch;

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

test("interview attachments are stored encrypted on filesystem with strict AAD and deleted cleanly", async () => {
  const companyId = "00000000-0000-4000-8000-000000000001";
  const interviewId = "00000000-0000-4000-8000-000000000201";
  const otherInterviewId = "00000000-0000-4000-8000-000000000202";
  const attachmentId = "00000000-0000-4000-8000-000000000301";
  const plaintext = Buffer.from("CONFIDENTIAL-ATTACHMENT-BYTES", "utf8");

  const path = attachmentFilePath(companyId, interviewId, attachmentId);
  assert.equal(
    path,
    join(dir, "interviews", companyId, interviewId, `${attachmentId}.enc`),
  );
  await writeEncryptedAttachmentFile(
    companyId,
    interviewId,
    attachmentId,
    plaintext,
  );
  const rawDisk = await readFile(path);
  assert.ok(!rawDisk.includes(plaintext));

  const decoded = await readEncryptedAttachmentFile(
    companyId,
    interviewId,
    attachmentId,
  );
  assert.deepEqual(decoded, plaintext);

  const misplaced = attachmentFilePath(
    companyId,
    otherInterviewId,
    attachmentId,
  );
  await mkdir(dirname(misplaced), { recursive: true });
  await copyFile(path, misplaced);
  await assert.rejects(
    readEncryptedAttachmentFile(companyId, otherInterviewId, attachmentId),
  );
  await deleteEncryptedAttachmentFile(companyId, interviewId, attachmentId);
  await assert.rejects(
    access(attachmentFilePath(companyId, interviewId, attachmentId)),
  );
});
