import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type pg from "pg";
import { encryptValue } from "../../../server/lib/encryption";
import { recoverExpiredLeases } from "../../../server/domains/implementations/scheduler";
import {
  renewLease,
  withJobLease,
  type JobLease,
} from "../../../server/domains/implementations/lease";
import { cancelImplementation } from "../../../server/domains/implementations/service";
import type { ImplStepInput } from "../../../shared/schemas/implementations";

type Fixture = { impl: string; job: string; workspace: string; link: string };
type Step = { input: ImplStepInput; response: ServerResponse };

export async function verifyLeaseFencing(
  db: pg.Pool,
  projectId: string,
  repoId: string,
  create: () => Promise<Fixture>,
) {
  const admin = process.env.TEST_ADMIN_ID!;
  const token = join(process.env.FORGIA_FILES_DIR!, "fixture-token");
  await mkdir(process.env.FORGIA_FILES_DIR!, { recursive: true });
  await writeFile(token, "fixture-local-runtime-00000000000000000", {
    mode: 0o600,
  });
  await db.query(
    "INSERT INTO forgia_ai_connection(owner_id,provider,credential_encrypted,model) VALUES($1,'openai',$2,'gpt-test')",
    [
      admin,
      encryptValue(
        JSON.stringify({ type: "api_key", apiKey: "fixture" }),
        "ai-credential",
        admin + ":openai",
      ),
    ],
  );
  let waiting = Promise.withResolvers<Step>();
  const server = createServer(async (req, res) => {
    if (req.url !== "/step") {
      res.writeHead(204).end();
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const received = waiting;
    waiting = Promise.withResolvers<Step>();
    received.resolve({ input: JSON.parse(body), response: res });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = "http://127.0.0.1:" + address.port;
  const run = async () => {
    const step = waiting.promise;
    const done = promisify(execFile)(
      process.execPath,
      ["--import", "tsx", process.argv[1]!, "--execute"],
      {
        timeout: 30000,
        env: {
          ...process.env,
          FORGIA_IMPL_COORDINATOR_URL: url,
          FORGIA_PI_TOKEN_FILE: token,
          FORGIA_IMPL_SCHEDULER_ENABLED: "false",
        },
      },
    );
    const first = await Promise.race([
      step,
      done.then(() => {
        throw Error("scheduler stopped before dispatch");
      }),
    ]);
    assert.equal(first.input.repositories[0]?.id, repoId);
    assert.ok(first.input.repositories[0]?.path.includes(projectId));
    return { ...first, done };
  };
  const complete = (step: Step, summary: string) =>
    step.response.end(
      JSON.stringify({
        role: "supervisor",
        decision: { action: "complete", summary },
        skillVersion: "a".repeat(64),
      }),
    );
  const state = async (id: string) =>
    (
      await db.query(
        `SELECT i.state, i.revision, i.latest_summary,i.last_error_code, i.current_phase, i.usage, j.state AS job_state,j.lease_token,
 (SELECT count(*) FROM forgia_implementation_message WHERE implementation_id=i.id) AS messages,
 (SELECT count(*) FROM forgia_implementation_checkpoint WHERE implementation_id=i.id) AS checkpoints
 FROM forgia_implementation i JOIN public.forgia_implementation_job j ON j.implementation_id=i.id WHERE i.id=$1`,
        [id],
      )
    ).rows[0];
  const expire = async (job: string) => {
    await db.query(
      "UPDATE public.forgia_implementation_job SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
      [job],
    );
  };
  try {
    const { job, impl } = await create();
    const a = await run();
    const old = await state(impl);
    const lease = (
      await db.query<JobLease>(
        "SELECT * FROM public.forgia_implementation_job WHERE id=$1",
        [job],
      )
    ).rows[0]!;
    const signal = new AbortController().signal;
    await renewLease(lease, signal);
    await assert.rejects(
      withJobLease(db, lease, async (client) => {
        await client.query(
          "UPDATE forgia_implementation SET latest_summary='stale' WHERE id=$1",
          [impl],
        );
        await client.query(
          "UPDATE public.forgia_implementation_job SET lease_expires_at=clock_timestamp() WHERE id=$1",
          [job],
        );
      }),
      /lease-expired/,
    );
    assert.deepEqual(await state(impl), old);
    await expire(job);
    await assert.rejects(renewLease(lease, signal), /lease-expired/);
    await db.query(
      "ALTER TABLE forgia_implementation ADD CONSTRAINT block_recovery CHECK (state <> 'queued') NOT VALID",
    );
    let rejected = false;
    try {
      await recoverExpiredLeases();
    } catch {
      rejected = true;
    } finally {
      await db.query(
        "ALTER TABLE forgia_implementation DROP CONSTRAINT block_recovery",
      );
    }
    assert.deepEqual(
      await state(impl),
      old,
      "a failed tenant write must roll back queue recovery",
    );
    assert.ok(rejected, "recovery must report a failed transaction");
    await recoverExpiredLeases();
    await db.query(
      "UPDATE public.forgia_implementation_job SET retry_after=NULL WHERE id=$1",
      [job],
    );
    const b = await run();
    const successor = await state(impl);
    assert.notEqual(successor.lease_token, old.lease_token);
    await assert.rejects(renewLease(lease, signal), /lease-lost/);
    complete(a, "late result from A");
    await a.done;
    const after = await state(impl);
    complete(b, "result from B");
    await b.done;
    assert.deepEqual(
      after,
      successor,
      "A cannot change B's running state or history",
    );
    const final = await state(impl);
    assert.equal(final.latest_summary, "result from B");
    assert.equal(final.job_state, "completed");
    assert.equal(final.state, "ready_for_review");
    assert.equal(final.lease_token, null);
    assert.notEqual(a.input.sessionEpoch, b.input.sessionEpoch);

    const cancelled = await create();
    const active = await run();
    await cancelImplementation(
      admin,
      projectId,
      cancelled.impl,
      (await state(cancelled.impl)).revision,
    );
    complete(active, "result after cancellation");
    await active.done;
    const userCancel = await state(cancelled.impl);
    assert.equal(userCancel.state, "cancelled");
    assert.equal(userCancel.job_state, "cancelled");
    assert.equal(userCancel.latest_summary, null);
    assert.equal(userCancel.messages, "1");
    assert.equal(userCancel.checkpoints, "1");

    const timedOut = await create();
    const slow = await run();
    await db.query(
      "UPDATE public.forgia_implementation_job SET deadline_at=clock_timestamp() WHERE id=$1",
      [timedOut.job],
    );
    complete(slow, "result after deadline");
    await slow.done;
    const stopped = await state(timedOut.impl);
    assert.equal(stopped.state, "paused");
    assert.equal(stopped.job_state, "failed");
    assert.equal(stopped.last_error_code, "runtime-timeout");
    assert.equal(stopped.latest_summary, null);

    const lost = await create();
    const oldWorker = await run();
    await expire(lost.job);
    await recoverExpiredLeases();
    await db.query(
      "UPDATE public.forgia_implementation_job SET retry_after=NULL WHERE id=$1",
      [lost.job],
    );
    const replacement = await run();
    const expected = await state(lost.impl);
    oldWorker.response.writeHead(502).end();
    await oldWorker.done;
    const lateFailure = await state(lost.impl);
    replacement.response.writeHead(502).end();
    await replacement.done;
    assert.deepEqual(lateFailure, expected);
    const failed = await state(lost.impl);
    assert.equal(failed.state, "paused");
    assert.equal(failed.last_error_code, "worker-failed");
    assert.equal(failed.job_state, "failed");
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
