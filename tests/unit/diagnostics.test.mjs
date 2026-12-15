import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

test("diagnostic storage failure emits a bounded warning, tracks status and logs recovery", async () => {
  const require = createRequire(resolve(process.cwd(), "package.json"));
  const pg = require("pg");
  const originalQuery = pg.Pool.prototype.query;
  const originalWarn = console.warn;
  const originalEnv = { ...process.env };
  const warnings = [];
  const writes = [];
  process.env.DATABASE_URL = "postgres://localhost/unused";
  process.env.BETTER_AUTH_SECRET = "x".repeat(32);
  process.env.FORGIA_BOOTSTRAP_TOKEN = "x".repeat(32);
  let failWrites = true;
  let storedRow = null;
  pg.Pool.prototype.query = (sql, params) => {
    if (String(sql).includes("SELECT count(*)")) {
      return Promise.resolve({ rows: [{ total: storedRow ? 1 : 0 }] });
    }
    if (String(sql).includes("FROM public.forgia_diagnostic")) {
      return Promise.resolve({ rows: storedRow ? [storedRow] : [] });
    }
    if (failWrites) return Promise.reject(new Error("secret test payload"));
    writes.push(params);
    storedRow = {
      id: "1",
      createdAt: new Date().toISOString(),
      source: params[0],
      referenceId: params[1],
      event: params[2],
      organizationId: params[4],
      encrypted: params[3],
    };
    return Promise.resolve({ rows: [] });
  };
  console.warn = (message) => warnings.push(message);
  try {
    const { recordDiagnostic, readDiagnostics } = await import(
      pathToFileURL(
        resolve(process.cwd(), "server/domains/audit/diagnostics.ts"),
      )
    );
    recordDiagnostic({ source: "server", event: "test", details: {} });
    recordDiagnostic({ source: "server", event: "test", details: {} });
    await new Promise((done) => setImmediate(done));
    assert.deepEqual(warnings.map(JSON.parse), [
      { event: "diagnostic-storage-failed" },
    ]);
    const degraded = await readDiagnostics(1, 50, "", null);
    assert.ok(degraded.loggingStatus.failedCount >= 2);
    assert.ok(degraded.loggingStatus.lastFailureAt);

    failWrites = false;
    recordDiagnostic({ source: "server", event: "test-ok", details: {} });
    await new Promise((done) => setImmediate(done));
    await new Promise((done) => setImmediate(done));
    const recovery = writes.find(
      (item) => item[2] === "diagnostic-logging-degraded",
    );
    assert.ok(recovery);
    const { decryptValue } = await import(
      pathToFileURL(resolve(process.cwd(), "server/lib/encryption.ts"))
    );
    const parsed = JSON.parse(
      decryptValue(recovery[3], "diagnostic", "installation"),
    );
    assert.equal(parsed.kind, "logging-failed");
    assert.ok(parsed.logging.failedCount >= 2);
    const page = await readDiagnostics(1, 50, "", null);
    assert.equal(page.items[0].normalized.kind, "logging-failed");
  } finally {
    pg.Pool.prototype.query = originalQuery;
    console.warn = originalWarn;
    process.env = originalEnv;
  }
});

test("handled ticketing failures retain rich context and nested causes without leaking secrets", async () => {
  const require = createRequire(resolve(process.cwd(), "package.json"));
  const pg = require("pg");
  const { z } = require("zod");
  const originalQuery = pg.Pool.prototype.query;
  const originalFetch = globalThis.fetch;
  const originalEnv = { ...process.env };
  const writes = [];
  process.env.DATABASE_URL = "postgres://localhost/unused";
  process.env.BETTER_AUTH_SECRET = "x".repeat(32);
  process.env.FORGIA_BOOTSTRAP_TOKEN = "x".repeat(32);
  pg.Pool.prototype.query = (_sql, params) => {
    writes.push(params);
    return Promise.resolve({ rows: [] });
  };
  globalThis.fetch = async () => {
    throw new TypeError("fetch failed", {
      cause: new AggregateError(
        [
          Object.assign(
            new Error(
              "connect ETIMEDOUT https://user:pass@secret.invalid?token=very-secret",
            ),
            {
              code: "ETIMEDOUT",
              syscall: "connect",
            },
          ),
        ],
        "All attempts failed",
      ),
    });
  };
  try {
    const { ticketingRequest, ticketingWrite } = await import(
      pathToFileURL(resolve(process.cwd(), "server/domains/ticketing/http.ts"))
    );
    const context = { url: "https://example.test/", key: "very-secret" };
    await assert.rejects(
      ticketingRequest(context, "issues.json", z.object({}), {}, "Redmine"),
    );
    await assert.rejects(
      ticketingWrite(
        context,
        "issues.json",
        z.object({}),
        "Redmine",
        "POST",
        {},
      ),
      (error) => {
        assert.equal(error.rejected, false);
        assert.equal(error.reason, "timeout");
        return true;
      },
    );
    await new Promise((done) => setImmediate(done));
    const entry = writes.find((item) => item[2] === "ticketing-read-failed");
    assert.ok(entry);
    const { decryptValue } = await import(
      pathToFileURL(resolve(process.cwd(), "server/lib/encryption.ts"))
    );
    const decoded = JSON.parse(
      decryptValue(entry[3], "diagnostic", "installation"),
    );
    assert.equal(decoded.schemaVersion, 2);
    assert.equal(decoded.kind, "handled");
    assert.equal(decoded.category, "timeout");
    assert.equal(decoded.provider, "Redmine");
    assert.equal(decoded.reason, "timeout");
    assert.equal(decoded.external.provider, "Redmine");
    assert.equal(decoded.external.endpoint, "issues.json");
    assert.equal(decoded.external.host, "example.test");
    assert.equal(decoded.operation.area, "ticketing");
    assert.equal(decoded.operation.name, "ticketing.read");
    assert.ok(decoded.error.causes.some((c) => c.code === "ETIMEDOUT"));
    assert.ok(decoded.missingContext.some((m) => m.field === "request"));
    assert.doesNotMatch(
      JSON.stringify(writes),
      /very-secret|user:pass|secret\.invalid/,
    );
  } finally {
    pg.Pool.prototype.query = originalQuery;
    globalThis.fetch = originalFetch;
    process.env = originalEnv;
  }
});

test("exception classification handles AggregateError, PostgreSQL, crypto, validation and filesystem errors", async () => {
  const { failureCategory } = await import(
    pathToFileURL(resolve(process.cwd(), "server/domains/audit/failure.ts"))
  );
  assert.equal(
    failureCategory({ name: "TimeoutError", message: "secret" }),
    "timeout",
  );
  assert.equal(failureCategory({ cause: { code: "ENOTFOUND" } }), "dns");
  assert.equal(failureCategory({ code: "EAUTH" }), "authentication");
  assert.equal(
    failureCategory(
      new TypeError("fetch failed", {
        cause: new AggregateError([
          Object.assign(new Error("connect ECONNREFUSED"), {
            code: "ECONNREFUSED",
          }),
        ]),
      }),
    ),
    "connection",
  );
  assert.equal(
    failureCategory({ name: "DatabaseError", code: "42P01" }),
    "database",
  );
  assert.equal(
    failureCategory({ name: "DatabaseError", code: "08006" }),
    "connection",
  );
  assert.equal(
    failureCategory({ name: "DatabaseError", code: "57014" }),
    "timeout",
  );
  assert.equal(failureCategory({ code: "ENOENT" }), "filesystem");
  assert.equal(
    failureCategory({
      message: "Unsupported state or unable to authenticate data",
    }),
    "encryption",
  );
  assert.equal(failureCategory({ name: "ZodError" }), "validation");
  assert.equal(
    failureCategory({ code: "custom", message: "password" }),
    "unknown",
  );
});

test("unreadable interview links record safe HTTP diagnostics without leaking URL paths or tokens", async () => {
  const require = createRequire(resolve(process.cwd(), "package.json"));
  const pg = require("pg");
  const originalQuery = pg.Pool.prototype.query;
  const originalFetch = globalThis.fetch;
  const writes = [];
  pg.Pool.prototype.query = (_sql, params) => {
    writes.push(params);
    return Promise.resolve({ rows: [] });
  };
  globalThis.fetch = async () =>
    new Response("secret-response", { status: 403 });
  try {
    const { resolveTurnAttachments } = await import(
      pathToFileURL(
        resolve(process.cwd(), "server/domains/interviews/attachments.ts"),
      )
    );
    const interviewId = "00000000-0000-4000-8000-000000000001";
    const result = await resolveTurnAttachments(
      [
        {
          id: "1",
          kind: "link",
          name: "Private",
          mimeType: "text/plain",
          url: "https://example.test/secret?token=hidden",
          content: null,
          textContent: null,
        },
      ],
      interviewId,
    );
    assert.match(result.documents[0].content, /stato HTTP 403/);
    await new Promise((done) => setImmediate(done));
    const entry = writes.find((item) => item[2] === "attachment-link-failed");
    assert.equal(entry[1], interviewId);
    const { decryptValue } = await import(
      pathToFileURL(resolve(process.cwd(), "server/lib/encryption.ts"))
    );
    const decoded = JSON.parse(
      decryptValue(entry[3], "diagnostic", "installation"),
    );
    assert.equal(decoded.reason, "http-response");
    assert.equal(decoded.status, 403);
    assert.equal(decoded.external.status, 403);
    assert.ok(
      decoded.input.omitted.some((item) => item.field === "attachmentUrl"),
    );
    assert.doesNotMatch(JSON.stringify(writes), /hidden|secret/);
  } finally {
    pg.Pool.prototype.query = originalQuery;
    globalThis.fetch = originalFetch;
  }
});

test("request diagnostics redact secrets in values, extract dev/prod frames, DB metadata and safe paths", async () => {
  const {
    diagnosticInputDetails,
    diagnosticPath,
    diagnosticQuery,
    diagnosticErrorDetails,
    extractSafeFrames,
    extractDatabaseError,
    sanitizeDiagnosticText,
  } = await import(
    pathToFileURL(
      resolve(process.cwd(), "server/domains/audit/request-diagnostics.ts"),
    )
  );

  const scrubbed = sanitizeDiagnosticText(
    'Failed connecting postgres://forgia:dbpass@db.internal:5432/forgia?sslmode=require Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.sig1234567890 api_key="sk-proj-secret123456" Key (email)=(alice@example.com) already exists',
  );
  for (const leak of [
    "dbpass",
    "eyJhbGci",
    "sig1234567890",
    "sk-proj-secret123456",
    "alice@example.com",
  ]) {
    assert.ok(!scrubbed.includes(leak), `Should redact ${leak}: ${scrubbed}`);
  }

  const inputDetails = diagnosticInputDetails({
    action: "publish",
    revision: 3,
    confirmed: true,
    password: "hunter2",
    key: "arbitrary-key",
    text: "private conversation",
    provider: "arbitrary-secret",
    nesting: { password: "secret" },
    projectId: "00000000-0000-4000-8000-000000000001",
  });
  assert.deepEqual(inputDetails.fields, {
    action: "publish",
    revision: 3,
    confirmed: true,
    projectId: "00000000-0000-4000-8000-000000000001",
  });
  assert.equal(
    diagnosticInputDetails({ action: "propose" }).fields.action,
    "propose",
  );
  assert.ok(
    inputDetails.omitted.some(
      (item) =>
        item.field === "password" && item.reason === "sensitive-credential",
    ),
  );
  assert.ok(
    inputDetails.omitted.some(
      (item) => item.field === "text" && item.reason === "free-text-or-url",
    ),
  );

  assert.equal(
    diagnosticPath(
      "/api/projects/:id",
      "/api/projects/00000000-0000-4000-8000-000000000001?token=secret",
    ),
    "/api/projects/00000000-0000-4000-8000-000000000001",
  );
  assert.equal(
    diagnosticPath("/api/projects/:id", "/api/projects/secret-key"),
    "/api/projects/[redacted]",
  );
  assert.equal(
    diagnosticPath("/api/auth/[...all]", "/api/auth/sign-in/email"),
    "/api/auth/sign-in/email",
  );
  assert.equal(
    diagnosticPath(
      undefined,
      "/api/projects/00000000-0000-4000-8000-000000000001",
    ),
    "/api/projects/00000000-0000-4000-8000-000000000001",
  );
  assert.equal(
    diagnosticPath("/api/projects/:id", "/api/other/secret"),
    undefined,
  );

  const q = diagnosticQuery(
    "/api/admin/diagnostics?page=2&scope=company&token=supersecret&q=private",
  );
  assert.deepEqual(q.query, { page: 2, scope: "company" });
  assert.ok(q.omitted.some((item) => item.field === "query.token"));
  assert.ok(q.omitted.some((item) => item.field === "query.q"));

  const devProdFrames = extractSafeFrames(
    [
      "Error: boom",
      "    at saveProject (/root/projects/fucina-labs/forgIA/server/domains/projects/commands.ts:42:13)",
      "    at async handler (file:///app/.output/server/chunks/routes/api/projects.mjs:120:5)",
      "    at devHandler (file:///tmp/forgia-dev-123/.nuxt/dev/index.mjs?v=99:18:4)",
      "    at Client._handleErrorQuery (/app/node_modules/pg/lib/client.js:526:17)",
    ].join("\n"),
  );
  assert.equal(devProdFrames.stackStatus, "captured");
  assert.deepEqual(devProdFrames.frames, [
    {
      location: "server/domains/projects/commands.ts:42:13",
      fn: "saveProject",
      origin: "app",
    },
    {
      location: ".output/server/chunks/routes/api/projects.mjs:120:5",
      fn: "handler",
      origin: "app",
    },
    {
      location: ".nuxt/dev/index.mjs:18:4",
      fn: "devHandler",
      origin: "app",
    },
    {
      location: "node_modules/pg/lib/client.js:526:17",
      fn: "Client._handleErrorQuery",
      origin: "dependency",
    },
  ]);

  const pgErr = Object.assign(
    new Error('duplicate key value violates unique constraint "u_email"'),
    {
      name: "DatabaseError",
      code: "23505",
      severity: "ERROR",
      schema: "public",
      table: "user",
      constraint: "u_email",
      detail: "Key (email)=(alice@example.com) already exists.",
    },
  );
  assert.deepEqual(extractDatabaseError(new Error("wrap", { cause: pgErr })), {
    code: "23505",
    severity: "ERROR",
    schema: "public",
    table: "user",
    constraint: "u_email",
  });

  const errDetails = diagnosticErrorDetails(
    new Error("Outer Bearer tok-secret-123", { cause: pgErr }),
  );
  assert.equal(errDetails.name, "Error");
  assert.ok(!errDetails.message.includes("tok-secret-123"));
  assert.equal(errDetails.causes[0].code, "23505");

  const scrubbedCause = diagnosticErrorDetails(
    new Error("Bearer secret", { cause: new TypeError("password=hunter2") }),
  );
  assert.equal(scrubbedCause.message, "[redacted]");
  assert.equal(scrubbedCause.causes[0].name, "TypeError");
  assert.equal(scrubbedCause.causes[0].message, "credential=[redacted]");
});

test("non-request background diagnostics and v1 normalization behave deterministically", async () => {
  const require = createRequire(resolve(process.cwd(), "package.json"));
  const pg = require("pg");
  const originalQuery = pg.Pool.prototype.query;
  const writes = [];
  const { encryptValue, decryptValue } = await import(
    pathToFileURL(resolve(process.cwd(), "server/lib/encryption.ts"))
  );
  const legacyEncrypted = encryptValue(
    JSON.stringify({
      status: 500,
      errorType: "TypeError",
      reason: "unknown",
      frames: [],
    }),
    "diagnostic",
    "installation",
  );
  pg.Pool.prototype.query = (sql, params) => {
    if (String(sql).includes("SELECT count(*)")) {
      return Promise.resolve({ rows: [{ total: 1 }] });
    }
    if (String(sql).includes("FROM public.forgia_diagnostic")) {
      return Promise.resolve({
        rows: [
          {
            id: "42",
            createdAt: new Date().toISOString(),
            source: "server",
            referenceId: null,
            event: "server-error",
            organizationId: null,
            encrypted: legacyEncrypted,
          },
        ],
      });
    }
    writes.push(params);
    return Promise.resolve({ rows: [] });
  };
  try {
    const { runWithDiagnosticOperation, recordDiagnostic, readDiagnostics } =
      await import(
        pathToFileURL(
          resolve(process.cwd(), "server/domains/audit/diagnostics.ts"),
        )
      );
    await runWithDiagnosticOperation(
      { area: "database", name: "cleanup.diagnostics" },
      async () => {
        recordDiagnostic({
          source: "server",
          kind: "handled",
          event: "cleanup-diagnostics-failed",
          error: Object.assign(new Error("relation missing"), {
            name: "DatabaseError",
            code: "42P01",
            table: "forgia_diagnostic",
          }),
          organizationId: null,
        });
      },
      { missingContextReason: "Scheduled background task" },
    );
    await new Promise((done) => setImmediate(done));
    const written = writes.find(
      (item) => item[2] === "cleanup-diagnostics-failed",
    );
    assert.ok(written);
    const decoded = JSON.parse(
      decryptValue(written[3], "diagnostic", "installation"),
    );
    assert.equal(decoded.kind, "handled");
    assert.equal(decoded.category, "database");
    assert.equal(decoded.database.code, "42P01");
    assert.equal(decoded.operation.name, "cleanup.diagnostics");
    assert.ok(
      decoded.missingContext.some(
        (m) =>
          m.field === "request" && m.reason === "Scheduled background task",
      ),
    );

    const legacyPage = await readDiagnostics(1, 50, "", null);
    const legacy = legacyPage.items[0].normalized;
    assert.equal(legacy.schemaVersion, 1);
    assert.equal(legacy.kind, "unexpected");
    assert.equal(legacy.error.name, "TypeError");
    assert.equal(legacy.error.stackStatus, "app-frames-unavailable");

    const prevFlag = process.env.FORGIA_DIAGNOSTICS_ENABLED;
    process.env.FORGIA_DIAGNOSTICS_ENABLED = "false";
    const beforeDisabledCount = writes.length;
    try {
      recordDiagnostic({
        source: "server",
        kind: "handled",
        event: "should-not-write",
        organizationId: null,
      });
      await new Promise((done) => setImmediate(done));
      assert.equal(writes.length, beforeDisabledCount);
    } finally {
      if (prevFlag === undefined) delete process.env.FORGIA_DIAGNOSTICS_ENABLED;
      else process.env.FORGIA_DIAGNOSTICS_ENABLED = prevFlag;
    }
  } finally {
    pg.Pool.prototype.query = originalQuery;
  }
});
