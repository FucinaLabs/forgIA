import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import pg from "pg";
import {
  workerFailure,
  sanitizeDiagnostic,
  ProviderMessageError,
} from "../../runtime/errors.ts";
import {
  runtimeFailureSchema,
  runtimeErrorResponseSchema,
  interviewErrorMessages,
  interviewErrorMessage,
} from "../../shared/schemas/ai-errors.ts";
import { translateMessage } from "../../shared/i18n/messages.ts";

test("Provider errors retain useful diagnostics, including unknown provider messages", () => {
  const raw =
    '429 {"error":{"type":"FreeUsageLimitError","message":"Free usage limit reached. Free models work in OpenCode; subscribe to keep going"},"request":{"prompt":"private conversation"}}';
  const failure = workerFailure(new ProviderMessageError(raw));
  assert.equal(failure.error, "provider-limit");
  assert.equal(failure.providerStatus, 429);
  assert.equal(
    failure.detail,
    "Free usage limit reached. Free models work in OpenCode; subscribe to keep going",
  );
  assert.ok(!JSON.stringify(failure).includes("private conversation"));
  for (const [message, code] of [
    [
      '{"error":{"code":"invalid_api_key","message":"Incorrect API key"}}',
      "provider-auth",
    ],
    [
      '{"error":{"code":"model_not_found","message":"Unknown model"}}',
      "provider-model",
    ],
    ["503 overloaded_error: Please try later", "provider-unavailable"],
    ["fetch failed: ECONNREFUSED", "provider-unavailable"],
    ["A new provider condition we have never seen", "provider-error"],
    [
      '{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":"Quota reached"}}',
      "provider-limit",
    ],
  ]) {
    const result = workerFailure(new ProviderMessageError(message));
    assert.equal(result.error, code, message);
    assert.ok(result.detail);
    assert.equal(runtimeFailureSchema.safeParse(result).success, true);
  }
  assert.deepEqual(
    workerFailure(new Error("internal exception containing private data")),
    { error: "provider-or-output-failed" },
  );
  assert.deepEqual(workerFailure(new Error("model-not-supported")), {
    error: "model-not-supported",
  });
});

test("Diagnostics redact supplied keys and OAuth credentials before extracting or truncating", () => {
  const credentials = {
    apiKey: 'vendor-secret-"odd{value-without-a-standard-prefix',
    credential: {
      access: "opaque-access-value",
      refresh: "opaque-refresh-value",
    },
    baseUrl: "https://user:password@provider.test/v1?key=hidden",
  };
  const values = [
    credentials.apiKey,
    credentials.credential.access,
    credentials.credential.refresh,
    credentials.baseUrl,
  ];
  const raw = JSON.stringify({
    error: { message: `Access refused ${values.join(" ")}` },
    request: {
      messages: "private conversation",
      authorization: credentials.apiKey,
    },
  });
  const failure = workerFailure(new ProviderMessageError(raw), credentials);
  assert.equal(failure.error, "provider-error");
  assert.match(failure.detail, /Access refused/);
  const diagnostic = sanitizeDiagnostic(
    `${values.join(" ")} ${values.map(encodeURIComponent).join(" ")} ${"x".repeat(1500)} ${credentials.apiKey}`,
    credentials,
  );
  for (const secret of values) {
    assert.ok(!JSON.stringify(failure).includes(secret));
    assert.ok(!diagnostic.includes(secret));
    assert.ok(!diagnostic.includes(encodeURIComponent(secret)));
  }
  assert.ok(!diagnostic.includes("vendor-secret-"));
  assert.ok(diagnostic.length <= 1000);
  assert.doesNotThrow(() =>
    sanitizeDiagnostic("invalid unicode", { apiKey: "\ud800" }),
  );
  const redacted = sanitizeDiagnostic(
    'Authorization: Bearer opaque-token Basic opaque-basic api_key="other-secret" refresh_token=other-refresh https://user:pass@provider.test/secret?token=hidden sk-test-12345 oc_sk_test1234 AIzaFixtureKey github_pat_fixture',
  );
  for (const value of [
    "opaque-token",
    "opaque-basic",
    "other-secret",
    "other-refresh",
    "user:pass",
    "hidden",
    "sk-test-12345",
    "oc_sk_test1234",
    "AIzaFixtureKey",
    "github_pat_fixture",
  ])
    assert.ok(!redacted.includes(value), value);
  assert.ok(!sanitizeDiagnostic("first\nsecond\u001b[31m").includes("\u001b"));
  assert.ok(
    !JSON.stringify(
      workerFailure(
        new ProviderMessageError('401 {"request": "private payload"'),
      ),
    ).includes("private payload"),
  );
  assert.deepEqual(workerFailure(new ProviderMessageError("x".repeat(65537))), {
    error: "provider-error",
  });
});

test("Public guidance accepts fixed codes only, is translated, and dashboards contain no credentials", () => {
  for (const source of Object.values(interviewErrorMessages))
    assert.notEqual(translateMessage("en", source), source);
  assert.equal(
    interviewErrorMessage("unexpected provider text"),
    interviewErrorMessages.generic,
  );
  assert.equal(
    interviewErrorMessage("provider-limit"),
    interviewErrorMessages.limit,
  );
  assert.equal(
    interviewErrorMessage("runtime-busy"),
    interviewErrorMessages.busy,
  );
  assert.equal(
    interviewErrorMessage("reply-missing"),
    interviewErrorMessages.replyMissing,
  );
  assert.equal(
    runtimeFailureSchema.safeParse({ error: "untrusted-message" }).success,
    false,
  );
  assert.equal(
    runtimeFailureSchema.safeParse({
      error: "provider-error",
      detail: "x".repeat(1001),
    }).success,
    false,
  );
  assert.deepEqual(
    runtimeErrorResponseSchema.parse({
      error: "runtime-failed",
      code: "provider-limit",
      detail: "private provider message",
    }),
    { error: "runtime-failed", code: "provider-limit" },
  );
});

test("Internal failure transport retains allowlisted trace and drops unexpected data", () => {
  const parsed = runtimeErrorResponseSchema.parse({
    error: "runtime-failed",
    code: "reply-missing",
    diagnostics: {
      trace: [
        {
          event: "tool-end",
          tool: "propose_ticket",
          failed: true,
          reason: "reply-not-ready",
          args: "private-conversation",
        },
      ],
      credential: "private-credential",
    },
  });
  assert.equal(parsed.diagnostics.trace[0].reason, "reply-not-ready");
  assert.ok(!JSON.stringify(parsed).includes("private-"));
  assert.equal(
    runtimeErrorResponseSchema.safeParse({
      error: "runtime-failed",
      diagnostics: { trace: Array(129).fill({ event: "agent-start" }) },
    }).success,
    false,
  );
});

test("Interview transport maps failures without exposing provider bodies and correlates operator logs", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forgia-diagnostic-test-"));
  const tokenPath = join(directory, "token");
  await writeFile(tokenPath, "fixture-runtime-token-".repeat(3));
  const values = {
    DATABASE_URL: "postgresql://unused.test/unused",
    BETTER_AUTH_SECRET: "fixture-test-secret-".repeat(3),
    FORGIA_BOOTSTRAP_TOKEN: "fixture-bootstrap-".repeat(3),
    FORGIA_PI_COORDINATOR_URL: "http://runtime.test:4319",
    FORGIA_PI_TOKEN_FILE: tokenPath,
  };
  const previous = Object.fromEntries(
    Object.keys(values).map((key) => [key, process.env[key]]),
  );
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const originalQuery = pg.Pool.prototype.query;
  pg.Pool.prototype.query = () =>
    Promise.reject(new Error("fixture database failure"));
  const logs = [];
  console.warn = (line) => logs.push(JSON.parse(line));
  Object.assign(process.env, values);
  t.after(async () => {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
    pg.Pool.prototype.query = originalQuery;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(directory, { recursive: true, force: true });
  });
  const { isDiagnosticErrorRecorded } =
    await import("../../server/domains/audit/diagnostics.ts");
  const { executeInterview, runtimeProgress } =
    await import("../../server/domains/interviews/preview.ts");
  const input = {
    topic: "private topic",
    mode: "new",
    history: [],
    provider: "opencode",
    model: "fixture-model",
    apiKey: "fixture-api-key",
    jobId: "00000000-0000-4000-8000-000000000001",
  };
  for (const [status, payload, expected] of [
    [
      502,
      {
        error: "runtime-failed",
        code: "provider-limit",
        detail: "private provider message",
      },
      interviewErrorMessages.limit,
    ],
    [
      502,
      { error: "runtime-failed", code: "provider-auth" },
      interviewErrorMessages.authentication,
    ],
    [
      502,
      { error: "runtime-failed", code: "provider-model" },
      interviewErrorMessages.model,
    ],
    [
      502,
      { error: "runtime-failed", code: "provider-unavailable" },
      interviewErrorMessages.unavailable,
    ],
    [
      502,
      {
        error: "runtime-failed",
        code: "reply-missing",
      },
      interviewErrorMessages.replyMissing,
    ],
    [
      502,
      {
        error: "runtime-failed",
        code: "unknown",
        detail: "private provider message",
      },
      interviewErrorMessages.generic,
    ],
    [504, {}, interviewErrorMessages.timeout],
    [429, {}, interviewErrorMessages.busy],
  ]) {
    globalThis.fetch = async () => Response.json(payload, { status });
    await assert.rejects(executeInterview(input, []), (error) => {
      assert.equal(error.statusCode, status);
      assert.equal(error.message, expected);
      assert.equal(isDiagnosticErrorRecorded(error), true);
      assert.equal(
        error.data?.code,
        status === 429 ? "runtime-busy" : undefined,
      );
      assert.ok(!JSON.stringify(error).includes("private provider message"));
      return true;
    });
  }
  globalThis.fetch = async () =>
    Response.json({ stage: "queued", queuePosition: 2, queueLength: 3 });
  assert.deepEqual(await runtimeProgress(input.jobId), {
    progress: "queued",
    queuePosition: 2,
    queueLength: 3,
  });
  globalThis.fetch = async () =>
    Response.json({ stage: "queued", queuePosition: 0, queueLength: 999 });
  assert.deepEqual(await runtimeProgress(input.jobId), {
    progress: "queued",
  });
  globalThis.fetch = async () => Response.json({}, { status: 500 });
  assert.deepEqual(await runtimeProgress(input.jobId), {
    progress: "preparing",
  });
  globalThis.fetch = async () => {
    throw new DOMException("timeout with private data", "TimeoutError");
  };
  await assert.rejects(
    executeInterview(input, []),
    (error) =>
      error.statusCode === 504 &&
      error.message === interviewErrorMessages.timeout,
  );
  for (const entry of logs.filter(
    (item) => item.event === "interview-runtime-failed",
  )) {
    assert.equal(entry.event, "interview-runtime-failed");
    assert.equal(entry.jobId, input.jobId);
    assert.equal(entry.provider, input.provider);
    assert.equal(entry.detail, undefined);
  }
  assert.ok(logs.some((entry) => entry.code === "provider-limit"));
});

test("The interface displays translated, allowlisted guidance for server errors", async (t) => {
  const previous = globalThis.tryUseNuxtApp;
  t.after(() => {
    if (previous === undefined) delete globalThis.tryUseNuxtApp;
    else globalThis.tryUseNuxtApp = previous;
  });
  globalThis.tryUseNuxtApp = () => ({
    $tx: (source) => translateMessage("en", source),
  });
  const source = await readFile(
    new URL("../../app/utils/errors.ts", import.meta.url),
    "utf8",
  );
  const compiled = ts
    .transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ESNext,
      },
    })
    .outputText.replace(
      '"#shared/schemas/ai-errors"',
      JSON.stringify(
        new URL("../../shared/schemas/ai-errors.ts", import.meta.url).href,
      ),
    );
  const { formatActionError } = await import(
    `data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`
  );
  for (const message of Object.values(interviewErrorMessages))
    assert.equal(
      formatActionError({ status: 502, data: { message } }),
      translateMessage("en", message),
    );
  assert.equal(
    formatActionError({
      status: 502,
      data: { message: "private provider body" },
    }),
    "Action failed. Try again.",
  );
});
