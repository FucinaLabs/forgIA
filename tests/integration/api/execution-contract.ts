import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import type pg from "pg";
import type { ImplementationExecutor } from "../../../server/domains/implementations/execution";
import { prepareReviewedPublication } from "../../../server/domains/implementations/review";
import {
  claimNextFairJob,
  executeClaimedJob,
} from "../../../server/domains/implementations/scheduler";
import {
  cancelImplementation,
  resumeImplementation,
} from "../../../server/domains/implementations/service";
import { renewLease } from "../../../server/domains/implementations/lease";
import type { StoredImplementationRepoRow } from "../../../server/domains/implementations/store";

function offer() {
  return {
    id: randomUUID(),
    organizationId: process.env.TEST_ORG_ID!,
    available: true,
    draining: false,
    implementation: 2,
    interview: 3,
  };
}

export async function verifyIndependentExecution(db: pg.Pool, jobId: string) {
  const target = offer();
  assert.equal(
    await claimNextFairJob([
      { ...offer(), organizationId: randomUUID() },
      { ...offer(), implementation: 0 },
      { ...offer(), draining: true },
      { ...offer(), available: false },
    ]),
    null,
  );
  const claims = await Promise.all([
    claimNextFairJob([target]),
    claimNextFairJob([target]),
  ]);
  assert.equal(claims.filter(Boolean).length, 1);
  const job = claims.find((j) => j !== null)!;
  assert.equal(job.id, jobId);
  assert.equal(job.runner_id, target.id);
  await assert.rejects(
    renewLease(
      { ...job, runner_id: randomUUID() },
      new AbortController().signal,
    ),
    /lease-lost/,
  );
  const worker = spawn(
    process.execPath,
    ["--permission", "tests/fixtures/execution-runner.mjs"],
    { env: {}, stdio: ["pipe", "pipe", "inherit"], timeout: 15000 },
  );
  const closed = once(worker, "close");
  const replies = createInterface({ input: worker.stdout })[
    Symbol.asyncIterator
  ]();
  async function call<T>(method: string, ...args: unknown[]): Promise<T> {
    worker.stdin.write(JSON.stringify({ method, args }) + "\n");
    const reply = await replies.next();
    assert.ok(!reply.done, "executor stopped");
    return JSON.parse(reply.value).value;
  }
  const unexpected = async () => assert.fail("unexpected operation");
  const executor: ImplementationExecutor = {
    runnerId: target.id,
    rules: async () => [],
    preparation: {
      reserve: unexpected,
      clone: unexpected,
      discard: unexpected,
    },
    workspace: {
      exists: (ref) => call("exists", ref),
      snapshot: (ref, base, rules) => call("snapshot", ref, base, rules),
      verify: (ref, review) => call("verify", ref, review),
      check: (ref, base, tree) => call("check", ref, base, tree),
      discardVersion: unexpected,
    },
    stage: (intent) => call("stage", intent),
    run: (intent) => call("run", intent),
    collect: (intent) => call("collect", intent),
    discard: (intent) => call("discard", intent),
  };
  try {
    await executeClaimedJob(job, executor);
    const state = (
      await db.query(
        `SELECT i.state,i.revision,workspace_runner_id,last_error_code,branch_name,
   (SELECT count(*)::int FROM forgia_implementation_checkpoint c WHERE c.job_id=$1 AND c.phase='coder' AND c.status='completed') promotions
   FROM forgia_implementation i WHERE id=$2`,
        [job.id, job.implementation_id],
      )
    ).rows[0];
    assert.equal(state.state, "ready_for_review", JSON.stringify(state));
    assert.equal(state.promotions, 1);
    assert.equal(state.workspace_runner_id, target.id);
    const [repo] = (
      await db.query<StoredImplementationRepoRow>(
        "SELECT * FROM forgia_implementation_repo WHERE implementation_id=$1",
        [job.implementation_id],
      )
    ).rows;
    assert.ok(repo?.workspace_generation);
    const reviewed = await prepareReviewedPublication(
      job.organization_id,
      job.project_id,
      job.implementation_id,
      [repo],
      state.branch_name,
      "fixture",
      {
        exists: executor.workspace.exists,
        commit: (...args) => call("commit", ...args),
      },
    );
    assert.equal(reviewed.commits?.get(repo.id), "c".repeat(40));
    // The owner survives a real user command and a fresh job, even when a
    // different runner of the same tenant offers empty slots first.
    const { owner_id: actor, project_id: project, implementation_id: id } = job;
    await cancelImplementation(actor, project, id, state.revision);
    await resumeImplementation(actor, project, id, {
      action: "resume",
      revision: state.revision + 1,
    });
    assert.equal(await claimNextFairJob([offer()]), null);
    const resumed = await claimNextFairJob([offer(), target]);
    assert.ok(resumed && resumed.id !== job.id && resumed.resume_from_seq > 0);
    assert.equal(resumed.runner_id, target.id);
    await executeClaimedJob(resumed, executor);
    const after = (
      await db.query(
        "SELECT i.state,r.workspace_generation FROM forgia_implementation i JOIN forgia_implementation_repo r ON r.implementation_id=i.id WHERE i.id=$1",
        [id],
      )
    ).rows[0];
    assert.deepEqual(after, {
      state: "ready_for_review",
      workspace_generation: repo.workspace_generation,
    });
    console.log(
      "cancelled -> resumed at checkpoint " +
        resumed.resume_from_seq +
        " -> ready_for_review, same runner and generation",
    );
  } finally {
    worker.stdin.end();
    assert.deepEqual(await closed, [0, null]);
  }
}

// Five global slots, four across two runners. The fifth job must wait.
// Contention measures the complete refused claim, including the lock query.
export async function measureClaims(db: pg.Pool, ids: string[]) {
  const runners = [offer(), offer()];
  const contender = await db.connect();
  const blocked: number[] = [],
    success: number[] = [];
  const timed = async (samples: number[]) => {
    const before = performance.now();
    const result = await claimNextFairJob(runners);
    samples.push(performance.now() - before);
    return result;
  };
  try {
    await contender.query("BEGIN");
    await contender.query("SELECT pg_advisory_xact_lock(50481504)");
    for (let i = 0; i < ids.length; i++)
      assert.equal(await timed(blocked), null);
  } finally {
    await contender.query("ROLLBACK");
    contender.release();
  }
  for (let i = 0; i < ids.length; i += 4) {
    const batch: string[] = [],
      owners: string[] = [];
    for (let slot = 0; slot < 4; slot++) {
      const job = await timed(success);
      assert.ok(job && ids.includes(job.id));
      batch.push(job.id);
      owners.push(job.runner_id);
    }
    assert.notEqual(owners[0], owners[1]);
    for (const runner of runners)
      assert.equal(owners.filter((id) => id === runner.id).length, 2);
    assert.equal(await claimNextFairJob(runners), null);
    await db.query(
      "UPDATE public.forgia_implementation_job SET state='completed',lease_token=NULL,lease_expires_at=NULL WHERE id=ANY($1::uuid[])",
      [batch],
    );
    if (i + 4 === ids.length) {
      await db.query(
        "UPDATE public.forgia_implementation_job SET state='queued' WHERE id=$1",
        [batch[0]],
      );
      assert.equal(
        await claimNextFairJob(runners.filter((r) => r.id !== owners[0])),
        null,
      );
      assert.equal(await claimNextFairJob(), null);
      const retry = await claimNextFairJob(runners);
      assert.equal(retry?.id, batch[0]);
      assert.equal(retry?.runner_id, owners[0]);
      await db.query(
        "UPDATE public.forgia_implementation_job SET state='completed',lease_token=NULL,lease_expires_at=NULL WHERE id=$1",
        [batch[0]],
      );
    }
  }
  const p95 = (values: number[]) =>
    values
      .sort((a, b) => a - b)
      [Math.ceil(0.95 * values.length) - 1]!.toFixed(3);
  console.log(
    `scheduler n=${ids.length} claim_p95_ms=${p95(success)} lock_busy_p95_ms=${p95(blocked)}`,
  );
}
