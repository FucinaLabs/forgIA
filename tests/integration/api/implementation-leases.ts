import { verifyRunnerProtocol } from "./runner-protocol";
import { verifyIndependentExecution } from "./execution-contract";
import { createProjectKnowledge } from "../../../server/domains/projects/knowledge";
import { createOrganizationKnowledge } from "../../../server/domains/organizations/knowledge";
import { pinExecutionAccess } from "../../../server/domains/implementations/execution-access";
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
  rmdir,
  rename,
  unlink,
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
import {
  cancelImplementation,
  getImplementationDiff,
} from "../../../server/domains/implementations/service";
import { implementationWorkspacePath } from "../../../server/domains/repositories/git-workspace";
import { prepareReviewedPublication } from "../../../server/domains/implementations/review";
import { readEncryptedDiffArtifact } from "../../../server/domains/implementations/artifact-storage";
import type { StoredImplementationRepoRow } from "../../../server/domains/implementations/store";
import type { ImplStepInput } from "../../../shared/schemas/implementations";

type Fixture = {
  resource: string | null;
  impl: string;
  job: string;
  workspace: string;
  link: string;
};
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
  let releases = 0;
  let waiting = Promise.withResolvers<Step>();
  const server = createServer(async (req, res) => {
    if (req.url?.startsWith("/release/")) releases++;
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
  const execute = (
    limits: Record<string, string> = {},
    command = "--execute",
  ) =>
    promisify(execFile)(
      process.execPath,
      ["--import", "tsx", process.argv[1]!, command],
      {
        timeout: 30000,
        env: {
          ...process.env,
          FORGIA_IMPL_COORDINATOR_URL: url,
          FORGIA_PI_TOKEN_FILE: token,
          FORGIA_IMPL_SCHEDULER_ENABLED: "false",
          ...limits,
        },
      },
    );
  const run = async (limits?: Record<string, string>) => {
    const step = waiting.promise;
    const done = execute(limits);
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
  const delegate = async (
    step: Step,
    done: Promise<unknown>,
    targetRole: "coder" | "reviewer" | "planner" = "coder",
  ) => {
    const incoming = waiting.promise;
    step.response.end(
      JSON.stringify({
        role: "supervisor",
        decision: {
          action: "delegate",
          targetRole,
          task: "fixture",
          rationale: "test",
        },
        skillVersion: "a".repeat(64),
      }),
    );
    const delegated = await Promise.race([
      incoming,
      done.then(() => {
        throw Error("missing delegated step");
      }),
    ]);
    assert.equal(delegated.input.role, targetRole);
    return delegated;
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
    {
      await verifyRunnerProtocol(db, create);
      const external = await create();
      // The Web has no workspace for this assignment, even during review.
      await rename(external.workspace, external.workspace + "-detached");
      await verifyIndependentExecution(db, external.job);
    }
    {
      const fixture = await create();
      await writeFile(join(fixture.workspace, "a.txt"), "changed\n");
      const step = await run();
      complete(step, "ready");
      await step.done;
      await db.query(
        "UPDATE forgia_implementation SET state='pushed',artifact_retention_pushed_days=1,artifacts_expire_at=now()-interval '1 day' WHERE id=$1",
        [fixture.impl],
      );
      const get = async () =>
        (
          await db.query(
            "SELECT has_diff_artifact,diff_artifact_id,artifacts_expire_at FROM forgia_implementation_repo r JOIN forgia_implementation i ON i.id=r.implementation_id WHERE r.id=$1",
            [fixture.link],
          )
        ).rows[0];
      const before = await get();
      assert.equal(before.has_diff_artifact, true);
      // A broken storage mount must leave the durable purge pending, but
      // readers must already see expiry. Use a symlink loop in the isolated root.
      const storage = join(
        process.env.FORGIA_FILES_DIR!,
        "implementations",
        process.env.TEST_ORG_ID!,
      );
      await rename(storage, storage + ".offline");
      try {
        await symlink(storage, storage);
        await execute({ FORGIA_IMPL_COORDINATOR_URL: "" }, "--cleanup");
        await assert.rejects(
          getImplementationDiff(admin, projectId, fixture.impl, repoId),
          { statusCode: 410 },
        );
        const pending = await db.query(
          "UPDATE forgia_implementation_cleanup SET next_attempt_at=now() WHERE implementation_id=$1 RETURNING clean_artifacts,clean_session",
          [fixture.impl],
        );
        assert.deepEqual(pending.rows, [
          { clean_artifacts: true, clean_session: true },
        ]);
      } finally {
        await unlink(storage);
        await rename(storage + ".offline", storage);
      }
      // Simulate an unavailable coordinator. Only the session release remains due.
      await execute({ FORGIA_IMPL_COORDINATOR_URL: "" }, "--cleanup");
      const retry = await db.query(
        "UPDATE forgia_implementation_cleanup SET next_attempt_at=now() WHERE implementation_id=$1 RETURNING clean_artifacts,clean_session",
        [fixture.impl],
      );
      assert.deepEqual(retry.rows, [
        { clean_artifacts: false, clean_session: true },
      ]);
      await execute({}, "--cleanup");
      await execute({}, "--cleanup");
      assert.equal(
        releases,
        1,
        "expired artifacts must be retired exactly once",
      );
      assert.deepEqual(await get(), {
        has_diff_artifact: false,
        diff_artifact_id: null,
        artifacts_expire_at: null,
      });
      await assert.rejects(
        getImplementationDiff(admin, projectId, fixture.impl, repoId),
        { statusCode: 410 },
      );
      await assert.rejects(
        readEncryptedDiffArtifact(
          process.env.TEST_ORG_ID!,
          fixture.impl,
          fixture.link,
          before.diff_artifact_id,
        ),
        { code: "ENOENT" },
      );
    }
    for (const length of [16_001, 32_000]) {
      const fixture = await create();
      const supervisor = await run();
      const planner = await delegate(supervisor, supervisor.done, "planner");
      const next = waiting.promise;
      const plan = "p".repeat(length);
      planner.response.end(
        JSON.stringify({ role: "planner", plan, skillVersion: "a".repeat(64) }),
      );
      const resumed = await Promise.race([
        next,
        supervisor.done.then(() => {
          throw Error("valid plan blocked the supervisor");
        }),
      ]);
      complete(resumed, "planned");
      await supervisor.done;
      assert.equal(resumed.input.context.latestPlan, plan);
      assert.equal(resumed.input.context.history.at(-1)?.content, plan);
      assert.equal((await state(fixture.impl)).state, "ready_for_review");
    }
    const doc = {
      title: "Context",
      category: "other" as const,
      content: "project text",
      enabled: true,
    };
    await createProjectKnowledge(admin, projectId, doc);
    await createOrganizationKnowledge(admin, { ...doc, content: "org text" });
    for (const [project, organization] of [
      [true, false],
      [false, true],
      [true, true],
    ] as const) {
      const fixture = await create();
      await db.query(
        "UPDATE forgia_implementation SET use_project_knowledge=$2,use_organization_knowledge=$3 WHERE id=$1",
        [fixture.impl, project, organization],
      );
      const step = await run();
      complete(step, "context received");
      await step.done;
      assert.equal(
        step.input.projectKnowledge?.[0]?.content,
        project ? "project text" : undefined,
      );
      assert.equal(
        step.input.organizationKnowledge?.[0]?.content,
        organization ? "org text" : undefined,
      );
      assert.equal((await state(fixture.impl)).state, "ready_for_review");
    }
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
    const verifyShell = async (step: Step) => {
      assert.doesNotMatch(JSON.stringify(step.input), /synthetic-redacted/);
      const cwd = join(stagedFile(step), "..");
      const result = await promisify(execFile)(
        "/bin/sh",
        [
          "-c",
          'test -r a.txt && for f in .env .forgiaignore nested/private restricted.dat; do if test -e "$f"; then echo "$f"; fi; done',
        ],
        { cwd },
      );
      assert.equal(
        result.stdout,
        "",
        "no excluded paths may be visible to the shell",
      );
    };
    await verifyShell(b);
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
    await verifyShell(coder);
    await rmdir(join(stagedFile(coder), "..", "nested"));
    await writeFile(join(stagedFile(coder), "..", ".env"), "replacement");
    await writeFile(join(stagedFile(coder), "..", ".forgiaignore"), "");
    await writeFile(
      join(stagedFile(coder), "..", "new.key"),
      "attempted output",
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
    await verifyShell(supervisor);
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
      link.workspace_resource,
    );
    assert.equal(
      await readFile(join(committed, "a.txt"), "utf8"),
      "accepted B\n",
    );
    for (const path of [".env", "nested/private/token", "restricted.dat"]) {
      assert.equal(
        await readFile(join(committed, path), "utf8"),
        "synthetic-redacted",
      );
    }
    assert.equal(
      await readFile(join(committed, ".forgiaignore"), "utf8"),
      "nested/private/\n",
    );
    await assert.rejects(access(join(committed, "new.key")), {
      code: "ENOENT",
    });
    assert.equal(link.diff_stats?.filesChanged, 1);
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
    for (const change of ["file", "pointer", "scratch", "none"]) {
      const reviewed = await create();
      await writeFile(join(reviewed.workspace, "a.txt"), "review this\n");
      const first = await run();
      const reviewer = await delegate(first, first.done, "reviewer");
      await verifyShell(reviewer);
      assert.equal(
        await readFile(stagedFile(reviewer), "utf8"),
        "review this\n",
      );
      if (change === "scratch")
        await writeFile(stagedFile(reviewer), "changed in review\n");
      if (change === "file")
        await writeFile(join(reviewed.workspace, "a.txt"), "unreviewed\n");
      if (change === "pointer")
        await db.query(
          "UPDATE forgia_implementation_repo SET diff_artifact_id=$2 WHERE id=$1",
          [reviewed.link, crypto.randomUUID()],
        );
      const next = waiting.promise;
      reviewer.response.end(
        JSON.stringify({
          role: "reviewer",
          review: {
            verdict: "approved",
            summary: "approved by fixture",
            criteriaMet: true,
            findings: [],
          },
          skillVersion: "a".repeat(64),
        }),
      );
      const after = await Promise.race([next, first.done.then(() => null)]);
      if (after) complete(after, "done");
      await first.done;
      const result = (
        await db.query(
          `SELECT i.latest_review, i.state,i.last_error_code,r.diff_stats,r.base_commit,
           (SELECT payload FROM forgia_implementation_checkpoint WHERE implementation_id=i.id AND phase='reviewer' AND status='completed') AS evidence
          FROM forgia_implementation i JOIN forgia_implementation_repo r ON r.implementation_id=i.id WHERE i.id=$1`,
          [reviewed.impl],
        )
      ).rows[0];
      if (change === "none") {
        assert.equal(result.state, "ready_for_review");
        assert.equal(result.latest_review.verdict, "approved");
        assert.deepEqual(result.evidence.repositories, [
          {
            repositoryId: repoId,
            baseCommit: result.base_commit,
            tree: result.diff_stats.reviewTree,
            diffDigest: result.diff_stats.diffDigest,
          },
        ]);
      } else {
        assert.equal(
          result.latest_review,
          null,
          "review cannot attest a different " + change,
        );
        assert.equal(result.evidence, null);
        assert.equal(result.state, "paused");
        assert.equal(result.last_error_code, "review-invalid");
        assert.equal(after, null);
      }
    }

    // A positive supervisor response cannot substitute for an enforced check.
    for (const [mode, clean, blocked] of [
      ["required", false, true],
      ["required", true, false],
      ["report", false, false],
      ["off", false, false],
    ] as const) {
      const fixture = await create();
      await writeFile(
        join(fixture.workspace, "a.txt"),
        clean ? "ok\n" : "private-fixture-value   \n",
      );
      const held = await run({ FORGIA_IMPL_PATCH_CHECK: mode });
      complete(held, "all tests passed");
      await held.done;
      const finished = await state(fixture.impl);
      assert.equal(finished.state, blocked ? "paused" : "ready_for_review");
      assert.equal(finished.job_state, blocked ? "failed" : "completed");
      if (blocked) {
        assert.equal(finished.last_error_code, "patch-check-failed");
        assert.equal(finished.latest_summary, null);
      }
      const evidence = (
        await db.query(
          `SELECT r.diff_stats, r.base_commit, c.payload FROM forgia_implementation_repo r
         JOIN forgia_implementation_checkpoint c ON c.implementation_id=r.implementation_id
         WHERE r.id=$1 AND c.phase='verify' AND c.job_id=$2`,
          [fixture.link, fixture.job],
        )
      ).rows[0];
      const check = evidence.diff_stats.patchCheck;
      assert.equal(
        check.status,
        mode === "off" ? "skipped" : clean ? "passed" : "failed",
      );
      assert.equal(check.exitCode, mode === "off" ? null : clean ? 0 : 2);
      assert.equal(check.jobId, fixture.job);
      assert.equal(check.repositoryId, repoId);
      assert.equal(check.tree, evidence.diff_stats.reviewTree);
      assert.equal(check.baseCommit, evidence.base_commit);
      assert.equal(check.diffDigest, evidence.diff_stats.diffDigest);
      assert.deepEqual(evidence.payload.checks, [check]);
      assert.doesNotMatch(JSON.stringify(check), /private-fixture-value/);
    }

    const oversized = await create();
    await Promise.race([
      execute({ FORGIA_IMPL_MAX_COPY_ENTRIES: "1" }),
      waiting.promise.then(() => {
        throw Error("dispatched an oversized workspace");
      }),
    ]);
    assert.equal(
      (await state(oversized.impl)).last_error_code,
      "workspace-entries",
    );
    assert.equal(
      (
        await db.query(
          "SELECT step_id FROM public.forgia_implementation_step_cleanup WHERE job_id=$1",
          [oversized.job],
        )
      ).rowCount,
      0,
    );

    const quotaCases = [
      { limits: { FORGIA_IMPL_MAX_COPY_MB: "1" }, code: "workspace-bytes" },
      {
        limits: { FORGIA_IMPL_MAX_COPY_ENTRIES: "8" },
        code: "workspace-entries",
      },
      { limits: { FORGIA_IMPL_MAX_COPY_DEPTH: "3" }, code: "workspace-depth" },
    ] as const;
    for (const { limits, code } of quotaCases) {
      const fixture = await create();
      const initial = await run(limits);
      const writer = await delegate(initial, initial.done);
      const path = join(stagedFile(writer), "..");
      if (code === "workspace-bytes") {
        // The visible file fits exactly. Restoring private files would overflow.
        await writeFile(stagedFile(writer), Buffer.alloc(1024 * 1024, 97));
      } else if (code === "workspace-entries") {
        for (let i = 0; i < 7; i++) await mkdir(join(path, "empty-" + i));
      } else {
        await mkdir(join(path, "one/two/three/four"), { recursive: true });
      }
      submit(writer);
      await Promise.race([
        initial.done,
        waiting.promise.then(() => {
          throw Error("accepted output over quota: " + code);
        }),
      ]);
      const stopped = await state(fixture.impl);
      assert.equal(stopped.state, "paused");
      assert.equal(stopped.job_state, "failed");
      assert.equal(stopped.last_error_code, code);
      assert.equal(
        (
          await db.query(
            "SELECT workspace_generation FROM forgia_implementation_repo WHERE id=$1",
            [fixture.link],
          )
        ).rows[0].workspace_generation,
        null,
      );
      await assert.rejects(access(path), { code: "ENOENT" });
      await assert.rejects(
        access(
          implementationWorkspacePath(
            org,
            projectId,
            fixture.impl,
            repoId,
            writer.input.stepId,
            fixture.resource,
          ),
        ),
        { code: "ENOENT" },
      );
      assert.equal(
        await readFile(join(fixture.workspace, "a.txt"), "utf8"),
        "base\n",
      );
      assert.equal(
        await readFile(join(fixture.workspace, ".env"), "utf8"),
        "synthetic-redacted",
      );
    }

    const collision = await create();
    const displacedParent = await run();
    const writer = await delegate(displacedParent, displacedParent.done);
    const parent = join(stagedFile(writer), "..", "nested");
    await rmdir(parent);
    await writeFile(parent, "not a directory");
    submit(writer);
    await Promise.race([
      displacedParent.done,
      waiting.promise.then(() => {
        throw Error("accepted a collision with a protected path");
      }),
    ]);
    assert.equal((await state(collision.impl)).state, "paused");
    assert.equal(
      await readFile(join(collision.workspace, "nested/private/token"), "utf8"),
      "synthetic-redacted",
    );
    assert.equal(
      (
        await db.query(
          "SELECT workspace_generation FROM forgia_implementation_repo WHERE id=$1",
          [collision.link],
        )
      ).rows[0].workspace_generation,
      null,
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
    // The owner retains organization membership but loses project management.
    await db.query('UPDATE public."user" SET "isAdmin"=false WHERE id=$1', [
      admin,
    ]);
    await db.query(
      "UPDATE public.forgia_organization_member SET is_admin=false WHERE person_id=$1 AND organization_id=$2",
      [admin, org],
    );
    const verifyRevocation = async (
      revoke: (fixture: Fixture) => Promise<unknown>,
      restore: () => Promise<unknown>,
      duringCoder = false,
    ) => {
      const revoked = await create();
      const held = await run();
      const step = duringCoder ? await delegate(held, held.done) : held;
      const before = await state(revoked.impl);
      try {
        await revoke(revoked);
        const runningLease = (
          await db.query<JobLease>(
            "SELECT * FROM public.forgia_implementation_job WHERE id=$1",
            [revoked.job],
          )
        ).rows[0]!;
        await assert.rejects(
          renewLease(
            { ...runningLease, access: { pool: db, provider: "openai" } },
            signal,
          ),
          /access-revoked/,
        );
        if (duringCoder) {
          await writeFile(stagedFile(step), "late result");
          submit(step);
        } else complete(step, "result after access revocation");
        await Promise.race([
          held.done,
          waiting.promise.then(() => {
            throw Error("unexpected step after revocation");
          }),
        ]);
        const denied = await state(revoked.impl);
        assert.equal(
          denied.latest_summary,
          before.latest_summary,
          "a revoked owner cannot commit a worker result",
        );
        assert.equal(denied.job_state, "failed");
        assert.equal(denied.state, "paused");
        assert.equal(denied.last_error_code, "access-revoked");
        assert.equal(denied.messages, before.messages);
        assert.deepEqual(denied.usage, before.usage);
        assert.equal(
          (
            await db.query(
              "SELECT workspace_generation FROM forgia_implementation_repo WHERE id=$1",
              [revoked.link],
            )
          ).rows[0].workspace_generation,
          null,
        );
      } finally {
        await restore();
      }
    };
    const grant = (active: boolean) =>
      db.query(
        "UPDATE forgia_project_person SET is_project_admin=$3 WHERE project_id=$1 AND person_id=$2",
        [projectId, admin, active],
      );
    await verifyRevocation(
      () => grant(false),
      () => grant(true),
    );
    await verifyRevocation(
      () =>
        db.query(
          "DELETE FROM public.forgia_organization_member WHERE organization_id=$1 AND person_id=$2",
          [org, admin],
        ),
      () =>
        db.query(
          "INSERT INTO public.forgia_organization_member(organization_id,person_id,is_admin) VALUES($1,$2,false)",
          [org, admin],
        ),
    );
    const mfa = (active: boolean) =>
      db.query('UPDATE public."user" SET "twoFactorEnabled"=$2 WHERE id=$1', [
        admin,
        active,
      ]);
    await verifyRevocation(
      () => mfa(false),
      () => mfa(true),
    );
    await verifyRevocation(
      () =>
        db.query("UPDATE forgia_project SET archived_at=now() WHERE id=$1", [
          projectId,
        ]),
      () =>
        db.query("UPDATE forgia_project SET archived_at=NULL WHERE id=$1", [
          projectId,
        ]),
    );
    const original = (
      await db.query("SELECT client_id FROM forgia_project WHERE id=$1", [
        projectId,
      ])
    ).rows[0].client_id;
    const target = crypto.randomUUID();
    await db.query(
      "INSERT INTO forgia_client(id,name) VALUES($1,'Transfer target')",
      [target],
    );
    const transfer = (id: string) =>
      db.query("UPDATE forgia_project SET client_id=$2 WHERE id=$1", [
        projectId,
        id,
      ]);
    await verifyRevocation(
      () => transfer(target),
      () => transfer(original),
    );
    await db.query("DELETE FROM forgia_client WHERE id=$1", [target]);
    await verifyRevocation(
      (fixture) =>
        db.query(
          "UPDATE forgia_implementation_repo SET source_identity_hash=NULL WHERE id=$1",
          [fixture.link],
        ),
      async () => undefined,
    );
    // Reconnect at the same revision, after dispatch to a coder.
    await verifyRevocation(
      async () => {
        const removed = await db.query(
          "DELETE FROM forgia_ai_connection WHERE owner_id=$1 AND provider='openai' RETURNING credential_encrypted,model,revision",
          [admin],
        );
        const oldConnection = removed.rows[0];
        await db.query(
          "INSERT INTO forgia_ai_connection(owner_id,provider,credential_encrypted,model,revision) VALUES($1,'openai',$2,$3,$4)",
          [
            admin,
            oldConnection.credential_encrypted,
            oldConnection.model,
            oldConnection.revision,
          ],
        );
      },
      async () => undefined,
      true,
    );
    const policy = (rules: string[]) =>
      db.query("UPDATE forgia_ai_exclusions SET rules=$1 WHERE id=1", [
        JSON.stringify(rules),
      ]);
    await verifyRevocation(
      () => policy(["a.txt"]),
      () => policy([]),
      true,
    );
    // Use a dedicated synthetic owner so the database cascades run while
    // an actual scheduler process is blocked on the step response.
    const removed = crypto.randomUUID();
    const deleting = await create();
    await db.query(
      'INSERT INTO public."user"(id,name,email,"twoFactorEnabled") VALUES($1,$2,$3,true)',
      [removed, "Temporary owner", removed + "@fixture.test"],
    );
    await db.query(
      "INSERT INTO public.forgia_organization_member(organization_id,person_id,is_admin) VALUES($1,$2,false) ON CONFLICT DO NOTHING",
      [org, removed],
    );
    await db.query(
      "INSERT INTO forgia_project_person(project_id,person_id,direct,is_project_admin) VALUES($1,$2,true,true)",
      [projectId, removed],
    );
    await db.query(
      "INSERT INTO forgia_ai_connection(owner_id,provider,credential_encrypted,model) VALUES($1,'openai',$2,'gpt-test')",
      [
        removed,
        encryptValue(
          JSON.stringify({ type: "api_key", apiKey: "fixture" }),
          "ai-credential",
          removed + ":openai",
        ),
      ],
    );
    await db.query("UPDATE forgia_implementation SET owner_id=$1 WHERE id=$2", [
      removed,
      deleting.impl,
    ]);
    await db.query(
      "UPDATE public.forgia_implementation_job SET owner_id=$1 WHERE id=$2",
      [removed, deleting.job],
    );
    await pinExecutionAccess(db, projectId, deleting.impl);
    const orphaned = await run();
    await db.query('DELETE FROM public."user" WHERE id=$1', [removed]);
    complete(orphaned, "result after owner deletion");
    await orphaned.done;
    const cleanup = await db.query(
      `
      SELECT clean_workspace,clean_session,clean_artifacts,
      EXISTS(SELECT 1 FROM public.forgia_implementation_job WHERE id=$2) AS job,
      EXISTS(SELECT 1 FROM forgia_implementation WHERE id=$1) AS implementation,
      EXISTS(SELECT 1 FROM forgia_implementation_checkpoint WHERE implementation_id=$1) AS checkpoint,
      EXISTS(SELECT 1 FROM forgia_implementation_message WHERE implementation_id=$1) AS message
      FROM forgia_implementation_cleanup WHERE implementation_id=$1`,
      [deleting.impl, deleting.job],
    );
    assert.deepEqual(cleanup.rows, [
      {
        clean_workspace: true,
        clean_session: true,
        clean_artifacts: true,
        job: false,
        implementation: false,
        checkpoint: false,
        message: false,
      },
    ]);

    const queued = await create();
    await db.query(
      "UPDATE forgia_ai_connection SET revision=revision+1 WHERE owner_id=$1 AND provider='openai'",
      [admin],
    );
    const done = execute();
    const unexpected = await Promise.race([
      done.then(() => null),
      waiting.promise,
    ]);
    if (unexpected) {
      complete(unexpected, "must never dispatch");
      await done;
      assert.fail("a connection change while queued must prevent dispatch");
    }
    const blocked = await state(queued.impl);
    assert.equal(blocked.last_error_code, "access-revoked");
    assert.equal(blocked.job_state, "failed");
    assert.equal(blocked.state, "paused");
    assert.equal(blocked.messages, "0");
    await db.query('UPDATE public."user" SET "isAdmin"=true WHERE id=$1', [
      admin,
    ]);
    await db.query(
      "UPDATE public.forgia_organization_member SET is_admin=true WHERE person_id=$1 AND organization_id=$2",
      [admin, org],
    );
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
