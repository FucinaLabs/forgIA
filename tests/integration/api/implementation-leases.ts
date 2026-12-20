import { cleanupRetiredSteps } from "../../../server/domains/implementations/step-workspace";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import {
  access,
  mkdir,
  open,
  readFile,
  symlink,
  writeFile,
} from "node:fs/promises";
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
import { implementationWorkspacePath } from "../../../server/domains/repositories/git-workspace";
import { prepareReviewedPublication } from "../../../server/domains/implementations/review";
import { readEncryptedDiffArtifact } from "../../../server/domains/implementations/artifact-storage";
import type { StoredImplementationRepoRow } from "../../../server/domains/implementations/store";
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
  const delegate = async (step: Step, done: Promise<unknown>) => {
    const incoming = waiting.promise;
    step.response.end(
      JSON.stringify({
        role: "supervisor",
        decision: {
          action: "delegate",
          targetRole: "coder",
          task: "fixture",
          rationale: "test",
        },
        skillVersion: "a".repeat(64),
      }),
    );
    const coder = await Promise.race([
      incoming,
      done.then(() => {
        throw Error("missing coder step");
      }),
    ]);
    assert.equal(coder.input.role, "coder");
    return coder;
  };
  const submit = (step: Step) =>
    step.response.end(
      JSON.stringify({
        role: "coder",
        summary: "applied",
        skillVersion: "a".repeat(64),
      }),
    );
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
    const scratch = join(
      process.env.FORGIA_IMPL_WORKSPACES_DIR! + "-steps",
      a.input.repositories[0]!.path,
    );
    await db.query(
      "UPDATE public.forgia_implementation_step_cleanup SET next_attempt_at=now() WHERE job_id=$1",
      [job],
    );
    await cleanupRetiredSteps();
    await access(scratch);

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
    const stagedFile = (step: Step) =>
      join(
        process.env.FORGIA_IMPL_WORKSPACES_DIR! + "-steps",
        step.input.repositories[0]!.path,
        "a.txt",
      );
    await writeFile(stagedFile(a), "uncommitted A");
    const contentB = await readFile(stagedFile(b), "utf8");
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
    assert.equal(
      contentB,
      "base\n",
      "A's stale writes cannot change B's workspace",
    );
    assert.notEqual(
      a.input.repositories[0]?.path,
      b.input.repositories[0]?.path,
    );
    assert.notEqual(a.input.sandboxId, b.input.sandboxId);
    await assert.rejects(access(stagedFile(a)), { code: "ENOENT" });
    await assert.rejects(access(stagedFile(b)), { code: "ENOENT" });
    const final = await state(impl);
    assert.equal(final.latest_summary, "result from B");
    assert.equal(final.job_state, "completed");
    assert.equal(final.state, "ready_for_review");
    assert.equal(final.lease_token, null);
    assert.notEqual(a.input.sessionEpoch, b.input.sessionEpoch);

    const coded = await create();
    const displaced = await run();
    const lateCoder = await delegate(displaced, displaced.done);
    await writeFile(stagedFile(lateCoder), "work by expired coder");
    await expire(coded.job);
    await recoverExpiredLeases();
    await db.query(
      "UPDATE public.forgia_implementation_job SET retry_after=NULL WHERE id=$1",
      [coded.job],
    );
    const current = await run();
    const coder = await delegate(current, current.done);
    assert.equal(await readFile(stagedFile(coder), "utf8"), "base\n");
    const beforeLate = await state(coded.impl);
    submit(lateCoder);
    await displaced.done;
    assert.deepEqual(await state(coded.impl), beforeLate);
    assert.equal(
      (
        await db.query(
          "SELECT workspace_generation FROM forgia_implementation_repo WHERE id=$1",
          [coded.link],
        )
      ).rows[0].workspace_generation,
      null,
    );
    await writeFile(stagedFile(coder), "accepted B\n");
    await symlink(token, join(stagedFile(coder), "..", "untrusted-link"));
    const retained = await open(stagedFile(coder), "r+");
    const next = waiting.promise;
    submit(coder);
    const supervisor = await Promise.race([
      next,
      current.done.then(() => {
        throw Error("coder did not checkpoint");
      }),
    ]);
    await retained.write("late FD", 0, "utf8");
    await retained.close();
    assert.equal(
      await readFile(stagedFile(supervisor), "utf8"),
      "accepted B\n",
    );
    await assert.rejects(
      access(join(stagedFile(supervisor), "..", "untrusted-link")),
      { code: "ENOENT" },
    );
    complete(supervisor, "done");
    await current.done;
    const link = (
      await db.query<StoredImplementationRepoRow>(
        "SELECT * FROM forgia_implementation_repo WHERE id=$1",
        [coded.link],
      )
    ).rows[0]!;
    assert.equal(link.workspace_generation, coder.input.stepId);
    assert.ok(link.diff_artifact_id);
    const org = process.env.TEST_ORG_ID!;
    assert.match(
      await readEncryptedDiffArtifact(
        org,
        coded.impl,
        link.id,
        link.diff_artifact_id,
      ),
      /accepted B/,
    );
    const committed = implementationWorkspacePath(
      org,
      projectId,
      coded.impl,
      repoId,
      link.workspace_generation,
    );
    assert.equal(
      await readFile(join(committed, "a.txt"), "utf8"),
      "accepted B\n",
    );
    const publish = await prepareReviewedPublication(
      org,
      projectId,
      coded.impl,
      [link],
      "forgia/review",
      "checked",
    );
    assert.ok(publish.commits?.get(link.id));
    assert.equal(
      await readFile(join(coded.workspace, "a.txt"), "utf8"),
      "base\n",
    );
    // A coordinator crash may strand scratch entries after their job ends.
    const orphan = crypto.randomUUID();
    const path = join(
      process.env.FORGIA_IMPL_WORKSPACES_DIR! + "-steps",
      org,
      projectId,
      orphan,
    );
    await mkdir(path, { mode: 0o700 });
    await db.query(
      "INSERT INTO public.forgia_implementation_step_cleanup(step_id,organization_id,project_id,job_id,attempt,next_attempt_at) VALUES($1,$2,$3,$4,1,now())",
      [orphan, org, projectId, coded.job],
    );
    await cleanupRetiredSteps();
    await assert.rejects(access(path), { code: "ENOENT" });
    await access(committed);
    assert.equal(
      (
        await db.query(
          "SELECT * FROM public.forgia_implementation_step_cleanup",
        )
      ).rowCount,
      0,
    );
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
