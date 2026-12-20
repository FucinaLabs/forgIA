import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import dns from "node:dns/promises";
import { once } from "node:events";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

const request = globalThis.fetch;
async function coordinator(t: TestContext, implementation: boolean) {
  const root = await mkdtemp(join(tmpdir(), "forgia-http-"));
  const token = randomUUID();
  const file = join(root, "token");
  await writeFile(file, token);
  const previous = process.env;
  process.env = {
    ...previous,
    FORGIA_PI_TOKEN_FILE: file,
    FORGIA_PI_TOKEN_PREVIOUS: "",
    FORGIA_PI_FIXTURE: "1",
    FORGIA_SESSIONS_DIR: "",
    FORGIA_AI_WORKERS: "1",
    FORGIA_AI_QUEUE_LIMIT: "3",
    FORGIA_AI_QUEUE_TIMEOUT_MS: "6000",
  };
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let calls = 0;
  let server!: http.Server;
  const listen = http.Server.prototype.listen;
  t.mock.method(http.Server.prototype, "listen", function (this: http.Server) {
    server = this;
    return Reflect.apply(listen, this, [0, "127.0.0.1"]);
  });
  t.mock.method(dns, "resolve4", async () => ["127.0.0.1", "127.0.0.2"]);
  syncBuiltinESMExports();
  // The HTTP entry point, slots, sessions and stream registry are real. Hold
  // the first worker response until the duplicate has been refused.
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: unknown, init: RequestInit) => {
      calls++;
      started.resolve();
      if (calls === 1) {
        init.signal?.addEventListener("abort", () => release.resolve(), {
          once: true,
        });
        await release.promise;
        init.signal?.throwIfAborted();
      }
      return Response.json({ error: "input-limit" }, { status: 502 });
    },
  );
  t.after(async () => {
    release.resolve();
    server?.closeAllConnections();
    server?.close();
    t.mock.restoreAll();
    syncBuiltinESMExports();
    process.env = previous;
    await rm(root, { recursive: true, force: true });
  });
  if (implementation) await import("../impl-coordinator.ts");
  else await import("../coordinator.ts");
  if (!server.listening) await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const headers = {
    authorization: "Bearer " + token,
    "content-type": "application/json",
  };
  const call = (path: string, data?: object) =>
    request("http://127.0.0.1:" + address.port + path, {
      headers,
      method: data ? "POST" : "GET",
      body: data ? JSON.stringify(data) : undefined,
      signal: AbortSignal.timeout(7000),
    });
  return {
    call,
    started: started.promise,
    release: release.resolve,
    calls: () => calls,
  };
}

const repoId = randomUUID();
const repo = { id: repoId, name: "scope", rules: [] };
const project = randomUUID() + "/" + randomUUID();
const provider = { provider: "fixture", model: "fixture", apiKey: "" };

test(
  "duplicate implementation requests cannot replace or drop the active cancellation handle",
  { timeout: 12000 },
  async (t) => {
    const fixture = await coordinator(t, true);
    const id = randomUUID(),
      stepId = randomUUID();
    const step = {
      ...provider,
      stepId,
      sandboxId: 3000,
      implementationId: id,
      sessionKey: id,
      sessionEpoch: 1,
      role: "planner",
      cycle: 0,
      maxReviewCycles: 3,
      branchName: "forgia/test",
      timeoutMs: 10000,
      ticket: { id: "1", title: "Test", description: "Plan", status: "open" },
      repositories: [
        {
          ...repo,
          baseBranch: "main",
          baseCommit: "a".repeat(40),
          path: project + "/" + stepId + "/" + repoId,
        },
      ],
      task: "Plan",
      context: { userFollowups: [], history: [] },
    };
    const pending = fixture.call("/step", step);
    try {
      await Promise.race([
        fixture.started,
        pending.then((r) => assert.fail("early status " + r.status)),
      ]);
      assert.equal((await fixture.call("/step", step)).status, 429);
      assert.equal(
        (await (await fixture.call("/health")).json()).activeSteps,
        1,
      );
      const other = randomUUID();
      assert.equal(
        (
          await fixture.call("/step", {
            ...step,
            implementationId: other,
            sessionKey: other,
          })
        ).status,
        429,
      );
      assert.equal(
        (await (await fixture.call("/abort/" + stepId, {})).json()).aborted,
        true,
      );
      assert.equal((await pending).status, 504);
      assert.equal((await fixture.call("/step", step)).status, 429);
      assert.equal(fixture.calls(), 1);
      assert.equal(
        (await (await fixture.call("/health")).json()).activeSteps,
        0,
      );
    } finally {
      fixture.release();
      await pending;
    }
  },
);

test(
  "a rejected duplicate cannot close the running interview stream or erase its progress",
  { timeout: 12000 },
  async (t) => {
    const fixture = await coordinator(t, false);
    const jobId = randomUUID();
    const turn = {
      ...provider,
      topic: "Duplicate test",
      history: [],
      mode: "new",
      sessionKey: randomUUID(),
      jobId,
      repositories: [
        { ...repo, commit: "b".repeat(40), path: project + "/" + repoId },
      ],
    };
    const pending = fixture.call("/interview-turn", turn);
    try {
      await Promise.race([
        fixture.started,
        pending.then((r) => assert.fail("early status " + r.status)),
      ]);
      assert.equal((await fixture.call("/interview-turn", turn)).status, 429);
      assert.equal(
        (await (await fixture.call("/progress/" + jobId)).json()).stage,
        "starting",
      );
      assert.equal(
        (
          await fixture.call("/interview-turn", {
            ...turn,
            sessionKey: randomUUID(),
          })
        ).status,
        429,
      );
      const queued = { ...turn, jobId: randomUUID(), sessionKey: randomUUID() };
      const waiting = fixture.call("/interview-turn", queued);
      // Wait for the queue event, not a fixed delay.
      try {
        const queueStream = await fixture.call("/stream/" + queued.jobId);
        assert.equal(
          (await (await fixture.call("/progress/" + queued.jobId)).json())
            .stage,
          "queued",
        );
        assert.equal(
          (
            await fixture.call("/interview-turn", {
              ...queued,
              sessionKey: randomUUID(),
            })
          ).status,
          429,
        );
        assert.equal(fixture.calls(), 1);
        fixture.release();
        assert.equal((await waiting).status, 502);
        assert.doesNotMatch(await queueStream.text(), /runtime-busy/);
      } finally {
        fixture.release();
        await waiting;
      }
      assert.equal((await pending).status, 502);
      assert.equal((await fixture.call("/interview-turn", turn)).status, 429);
      assert.equal(fixture.calls(), 2);
      const events = await (await fixture.call("/stream/" + jobId)).text();
      assert.match(events, /input-limit/);
      assert.doesNotMatch(events, /runtime-busy/);
    } finally {
      fixture.release();
      await pending;
    }
  },
);
