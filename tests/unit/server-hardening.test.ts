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
import { decryptValue } from "../../server/lib/encryption";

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

test("resolveTurnAttachments blocks local, metadata, and internal runtime hosts without fetching", async (t) => {
  const originalFetch = globalThis.fetch;
  let fetchCalled = false;
  globalThis.fetch = async () => {
    fetchCalled = true;
    return new Response("should not happen", { status: 200 });
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  for (const url of [
    "http://127.0.0.1:3000/api/health",
    "http://localhost:4319/health",
    "http://169.254.169.254/latest/meta-data/",
    "http://pi-coordinator:4319/health",
  ]) {
    const result = await resolveTurnAttachments(
      [
        {
          id: "1",
          kind: "link",
          name: "Internal",
          mimeType: "text/uri-list",
          url,
          content: null,
          textContent: null,
        },
      ],
      "00000000-0000-4000-8000-000000000001",
    );
    assert.equal(fetchCalled, false, `Must not fetch blocked URL: ${url}`);
    assert.match(result!.documents[0]!.content, /non consentito/);
  }

  globalThis.fetch = async (url) =>
    new Response(`Fetched ${String(url)}`, {
      status: 200,
      headers: { "content-type": "text/plain" },
    });
  const inline = await resolveTurnAttachments(
    [],
    "00000000-0000-4000-8000-000000000001",
    [
      "Vedi https://docs.example.test/spec. e ignora http://127.0.0.1:3000/internal",
    ],
  );
  assert.equal(inline?.documents.length, 1);
  assert.equal(inline?.documents[0]?.url, "https://docs.example.test/spec");
  assert.equal(
    inline?.documents[0]?.content,
    "Fetched https://docs.example.test/spec",
  );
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
