import type { AiExclusionsView } from "../../../shared/schemas/ai-exclusions";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { encryptBytes } from "../../../server/lib/encryption";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { integrationExec } from "../../support/integration-container";
import type pg from "pg";
import type { APIRequestContext } from "@playwright/test";

const execFileAsync = promisify(execFile);
const DEFAULT_ORG_ID = "00000000-0000-4000-8000-000000000001";

async function verifySourceUpgrade(db: pg.Pool, repoRowId: string) {
  const migration = await readFile(
    "server/database/migrations/062_implementation_repository_source.sql",
    "utf8",
  );
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    // A session-local copy of the pre-upgrade columns, with current and stale revisions.
    await client.query(
      `CREATE TEMP TABLE forgia_implementation_repo ON COMMIT DROP AS
       SELECT implementation_id, repository_id, base_branch, repository_revision + delta AS repository_revision
       FROM organization_default.forgia_implementation_repo CROSS JOIN generate_series(0,1) AS delta
       WHERE id=$1`,
      [repoRowId],
    );
    await client.query("SAVEPOINT interrupted");
    await client.query(migration);
    await client.query("ROLLBACK TO interrupted");
    await client.query(migration);
    const result = await client.query(
      `SELECT source_identity_hash=k.identity_hash AS verified
       FROM pg_temp.forgia_implementation_repo link
       JOIN public.forgia_repository_key k ON k.id=link.repository_id
       ORDER BY repository_revision`,
    );
    assert.deepEqual(result.rows, [{ verified: true }, { verified: null }]);
  } finally {
    await client.query("ROLLBACK").finally(() => client.release());
  }
}

async function runImplementationsSubprocess(input: {
  databaseUrl: string;
  adminId: string;
  authSecret: string;
  bootstrapToken: string;
}) {
  const rootDir = await mkdtemp(join(tmpdir(), "forgia-impl-int-"));
  const filesDir = join(rootDir, "files");
  const workspacesDir = join(rootDir, "workspaces");

  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [
        "--import",
        "tsx",
        join(
          process.cwd(),
          "tests/integration/api/implementations-subprocess.ts",
        ),
      ],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          DATABASE_URL: input.databaseUrl,
          BETTER_AUTH_SECRET: input.authSecret,
          FORGIA_BOOTSTRAP_TOKEN: input.bootstrapToken,
          FORGIA_FILES_DIR: filesDir,
          FORGIA_IMPL_WORKSPACES_DIR: workspacesDir,
          FORGIA_IMPL_STEPS_DIR: workspacesDir + "-steps",
          FORGIA_RUNNER_MODE: "self-hosted",
          FORGIA_IMPL_WORKERS: "1",
          FORGIA_IMPL_MAX_CONCURRENT_PER_USER: "2",
          FORGIA_IMPL_MAX_CONCURRENT_PER_ORG: "2",
          TEST_ORG_ID: DEFAULT_ORG_ID,
          TEST_ADMIN_ID: input.adminId,
        },
        timeout: 90_000,
      },
    );
    assert.match(stdout, /scheduler n=40 claim_p95_ms=/);
    console.log(stdout.trim());
    assert.equal(stderr.includes("AssertionError"), false, stderr);
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
}

export async function verifyImplementations(input: {
  db: pg.Pool;
  admin: APIRequestContext;
  member: APIRequestContext;
  memberId: string;
  adminId: string;
  databaseUrl: string;
  authSecret: string;
  bootstrapToken: string;
}) {
  const { db, admin, member, adminId } = input;

  // API checks: settings retention=0, paginated detail endpoint, SSE stream endpoint (Mai Code #6).
  const clientResp = await admin.post("/api/clients", {
    data: { name: "Impl API Client", description: "" },
  });
  assert.equal(clientResp.status(), 201, await clientResp.text());
  const client = (await clientResp.json()) as { id: string };
  try {
    const projectResp = await admin.post("/api/projects", {
      data: {
        clientId: client.id,
        name: "Impl API Project",
        description: "",
      },
    });
    assert.equal(projectResp.status(), 201, await projectResp.text());
    const project = (await projectResp.json()) as { id: string };

    const putSettings = await admin.put(
      `/api/projects/${project.id}/implementations/settings`,
      {
        data: {
          revision: 0,
          timeoutMs: 120_000,
          maxReviewCycles: 4,
          workspaceRetentionDays: 0,
          artifactRetentionPushedDays: 0,
          artifactRetentionUnpushedDays: 0,
        },
      },
    );
    assert.equal(putSettings.status(), 200, await putSettings.text());
    const saved = (await putSettings.json()) as {
      effective: {
        workspaceRetentionDays: number;
        artifactRetentionPushedDays: number;
        artifactRetentionUnpushedDays: number;
      };
    };
    assert.equal(saved.effective.workspaceRetentionDays, 0);
    assert.equal(saved.effective.artifactRetentionPushedDays, 0);
    assert.equal(saved.effective.artifactRetentionUnpushedDays, 0);

    // Non-member receives 404 (anti-enumeration) on an unassigned project's settings.
    const memberSettings = await member.get(
      `/api/projects/${project.id}/implementations/settings`,
    );
    assert.equal(memberSettings.status(), 404);

    const implId = randomUUID();
    await db.query(
      `INSERT INTO forgia_implementation(
         id, project_id, owner_id, connection_id, connection_revision, system_revision,
         external_ticket_id, ticket_snapshot, branch_name, state, revision, current_phase,
         cycle_count, max_review_cycles, timeout_ms,
         workspace_retention_days, artifact_retention_pushed_days, artifact_retention_unpushed_days,
         default_provider, default_model, role_models, ai_exclusion_policy, workspace_status
       ) VALUES (
         $1, $2, $3, NULL, 0, 0,
         'API-1', $4::jsonb, 'forgia/api-1', 'cancelled', 0, 'awaiting_user',
         0, 3, 120000,
         0, 0, 0,
         'openai', 'gpt-test', '{}'::jsonb, $5::jsonb, 'active'
       )`,
      [
        implId,
        project.id,
        adminId,
        JSON.stringify({
          id: "API-1",
          title: "API regression",
          description: "",
          status: "open",
          url: null,
          labels: [],
          metadata: {},
        }),
        JSON.stringify({ version: 1, capturedAt: null, repositories: [] }),
      ],
    );
    for (let seq = 1; seq <= 3; seq++) {
      await db.query(
        "INSERT INTO forgia_implementation_message(id, implementation_id, seq, role, cycle, kind, content, metadata) VALUES($1,$2,$3,'system',0,'status',$4,'{}'::jsonb)",
        [randomUUID(), implId, seq, `api-msg-${seq}`],
      );
    }
    const listUrl = `/api/projects/${project.id}/implementations?page=1&pageSize=10&states=cancelled,queued&q=API-1`;
    const page = await admin.get(listUrl);
    assert.equal(page.status(), 200);
    assert.equal((await page.json()).total, 1);
    assert.equal((await member.get(listUrl)).status(), 404);
    assert.equal(
      (await admin.get(listUrl.replace("page=1", "page=0"))).status(),
      400,
    );
    const detailResp = await admin.get(
      `/api/projects/${project.id}/implementations/${implId}?limit=2`,
    );
    assert.equal(detailResp.status(), 200, await detailResp.text());
    const detail = (await detailResp.json()) as {
      messagesTotal: number;
      messagesHasMore: boolean;
      messages: { seq: number }[];
    };
    assert.equal(detail.messagesTotal, 3);
    assert.equal(detail.messagesHasMore, true);
    assert.deepEqual(
      detail.messages.map((m) => m.seq),
      [2, 3],
    );

    const sseResp = await admin.get(
      `/api/projects/${project.id}/implementations/${implId}/stream`,
    );
    assert.equal(sseResp.status(), 200);
    assert.match(sseResp.headers()["content-type"] ?? "", /text\/event-stream/);
    const sseBody = await sseResp.text();
    assert.match(sseBody, /"state":"cancelled"/);
    assert.match(sseBody, /"type":"done"/);

    const commandUrl = `/api/projects/${project.id}/implementations/${implId}`;
    const streamUrl = commandUrl + "/stream";
    await db.query(
      "UPDATE forgia_implementation SET state='running' WHERE id=$1",
      [implId],
    );
    await db.query(
      "INSERT INTO forgia_project_person(project_id,person_id,direct,is_project_admin) VALUES($1,$2,true,true)",
      [project.id, input.memberId],
    );
    const openStream = async (context = member) => {
      const cookies = (await context.storageState()).cookies
        .map((cookie) => cookie.name + "=" + cookie.value)
        .join("; ");
      const response = await fetch(
        new URL(streamUrl, process.env.FORGIA_TEST_URL!),
        {
          headers: { cookie: cookies, "x-forgia-organization": DEFAULT_ORG_ID },
          signal: AbortSignal.timeout(12000),
        },
      );
      assert.equal(response.status, 200);
      const reader = response.body!.getReader();
      assert.match(
        new TextDecoder().decode((await reader.read()).value),
        /"state":"running"/,
      );
      return reader;
    };
    // Both identities can read the project. Restoring the administrator
    // must still terminate the subscription opened as the member.
    const impersonationStart = await admin.post("/api/impersonation/start", {
      data: { targetId: input.memberId },
    });
    assert.equal(
      impersonationStart.status(),
      200,
      await impersonationStart.text(),
    );
    let impersonated;
    try {
      impersonated = await openStream(admin);
    } finally {
      const restored = await admin.post("/api/impersonation/stop", {
        data: {},
      });
      assert.equal(restored.status(), 200, await restored.text());
    }
    assert.equal(
      (await impersonated.read()).done,
      true,
      "a stream cannot follow an identity change",
    );

    const stream = await openStream();
    const authorized = await openStream(admin);
    await db.query(
      "UPDATE forgia_project_person SET is_project_admin=false WHERE project_id=$1 AND person_id=$2",
      [project.id, input.memberId],
    );
    const cancelled = await admin.post(commandUrl, {
      data: { action: "cancel", revision: 0 },
    });
    assert.equal(cancelled.status(), 200, await cancelled.text());
    assert.match(
      new TextDecoder().decode((await authorized.read()).value),
      /"state":"cancelled"/,
    );
    const next = await stream.read();
    assert.equal(
      next.done,
      true,
      "a revoked member must not receive the next event",
    );
    assert.ok([403, 404].includes((await member.get(streamUrl)).status()));
    await db.query(
      "UPDATE forgia_implementation SET state='running' WHERE id=$1",
      [implId],
    );
    await db.query(
      "UPDATE forgia_project_person SET is_project_admin=true WHERE project_id=$1 AND person_id=$2",
      [project.id, input.memberId],
    );
    const idle = await openStream();
    await db.query(
      "DELETE FROM forgia_project_person WHERE project_id=$1 AND person_id=$2",
      [project.id, input.memberId],
    );
    assert.equal(
      (await idle.read()).done,
      true,
      "revocation closes an idle stream before its keepalive",
    );
    await db.query(
      "UPDATE forgia_implementation SET state='cancelled' WHERE id=$1",
      [implId],
    );

    // Regression (Mai Code #5): real HTTPS reconcile verifies remote commit SHA matches pending_push.commitSha.
    const repoResp = await admin.post(
      `/api/projects/${project.id}/repositories`,
      {
        data: {
          name: "impl-reconcile-fixture",
          url: "https://git-fixture:9443/public.git",
          visibility: "public",
          username: "oauth2",
          token: "",
          credentialMode: "temporary",
          referenceBranch: "",
        },
      },
    );
    assert.equal(repoResp.status(), 200, await repoResp.text());
    const repoCreated = (await repoResp.json()) as { id: string };
    const realMainSha = integrationExec("git-fixture", [
      "git",
      "--git-dir=/tmp/git-fixtures/public.git",
      "rev-parse",
      "main",
    ])
      .toString("utf8")
      .trim();
    assert.match(realMainSha, /^[a-f0-9]{40,64}$/);
    const wrongSha =
      realMainSha === "0".repeat(realMainSha.length)
        ? "1".repeat(realMainSha.length)
        : "0".repeat(realMainSha.length);
    const recImplId = randomUUID();
    const recRepoRowId = randomUUID();
    await db.query(
      `INSERT INTO forgia_implementation(
         id, project_id, owner_id, connection_id, connection_revision, system_revision,
         external_ticket_id, ticket_snapshot, branch_name, state, revision, current_phase,
         cycle_count, max_review_cycles, timeout_ms,
         workspace_retention_days, artifact_retention_pushed_days, artifact_retention_unpushed_days,
         default_provider, default_model, role_models, ai_exclusion_policy,
         workspace_status, pending_push
       ) VALUES (
         $1, $2, $3, NULL, 0, 0,
         'REC-1', $4::jsonb, 'main', 'uncertain', 0, 'push',
         0, 3, 120000,
         0, 0, 0,
         'openai', 'gpt-test', '{}'::jsonb, $5::jsonb,
         'active', $6::jsonb
       )`,
      [
        recImplId,
        project.id,
        adminId,
        JSON.stringify({
          id: "REC-1",
          title: "Reconcile SHA check",
          description: "",
          status: "open",
          url: null,
          labels: [],
          metadata: {},
        }),
        JSON.stringify({ version: 1, capturedAt: null, repositories: [] }),
        JSON.stringify({
          repositoryId: repoCreated.id,
          branchName: "main",
          commitSha: wrongSha,
          startedAt: new Date().toISOString(),
        }),
      ],
    );
    await db.query(
      `INSERT INTO forgia_implementation_repo(
         id, implementation_id, repository_id, repository_name, repository_revision,
         base_branch, base_commit, push_state, source_identity_hash
       ) VALUES ($1, $2, $3, 'impl-reconcile-fixture', 0, 'main', $4, 'uncertain',(SELECT identity_hash FROM public.forgia_repository_key WHERE id=$3))`,
      [recRepoRowId, recImplId, repoCreated.id, realMainSha],
    );
    await verifySourceUpgrade(db, recRepoRowId);
    const mismatchResp = await admin.post(
      `/api/projects/${project.id}/implementations/${recImplId}`,
      {
        data: {
          action: "reconcile",
          revision: 0,
          repositoryId: repoCreated.id,
          outcome: "pushed",
        },
      },
    );
    assert.equal(mismatchResp.status(), 409, await mismatchResp.text());
    assert.equal(
      (
        await db.query<{ push_state: string }>(
          "SELECT push_state FROM forgia_implementation_repo WHERE id=$1",
          [recRepoRowId],
        )
      ).rows[0]?.push_state,
      "uncertain",
    );
    await db.query(
      "UPDATE forgia_implementation SET pending_push = jsonb_set(pending_push, '{commitSha}', to_jsonb($2::text)) WHERE id=$1",
      [recImplId, realMainSha],
    );
    const matchResp = await admin.post(
      `/api/projects/${project.id}/implementations/${recImplId}`,
      {
        data: {
          action: "reconcile",
          revision: 0,
          repositoryId: repoCreated.id,
          outcome: "pushed",
        },
      },
    );
    assert.equal(matchResp.status(), 200, await matchResp.text());
    const afterRepo = (
      await db.query<{ push_state: string; pushed_commit: string }>(
        "SELECT push_state, pushed_commit FROM forgia_implementation_repo WHERE id=$1",
        [recRepoRowId],
      )
    ).rows[0];
    assert.equal(afterRepo?.push_state, "pushed");
    assert.equal(afterRepo?.pushed_commit, realMainSha);

    // Regression (Luna #2 post-pending_push): push failure after pending_push marks uncertain (never stuck in pushing).
    const dropRepoResp = await admin.post(
      `/api/projects/${project.id}/repositories`,
      {
        data: {
          name: "impl-push-drops-fixture",
          url: "https://git-fixture:9443/push-drops.git",
          visibility: "public",
          username: "oauth2",
          token: "",
          credentialMode: "temporary",
          referenceBranch: "",
        },
      },
    );
    assert.equal(dropRepoResp.status(), 200, await dropRepoResp.text());
    const dropRepo = (await dropRepoResp.json()) as { id: string };
    const exclusions = await admin.get(
      `/api/projects/${project.id}/repositories/${dropRepo.id}/ai-exclusions`,
    );
    assert.equal(exclusions.status(), 200, await exclusions.text());
    const policy = (await exclusions.json()) as AiExclusionsView;
    const capturedRules = [
      ...policy.inherited.flatMap((group) => group.rules),
      ...policy.rules,
    ];
    assert.ok(capturedRules.includes("fixture-sensitive/"));
    const dropImplId = randomUUID();
    const dropRepoRowId = randomUUID();
    const branchDrop = `forgia/push-drop-${dropImplId.slice(0, 8)}`;
    const wsSetup = integrationExec("forgia", [
      "node",
      "--input-type=module",
      "-e",
      [
        "import { mkdirSync, writeFileSync } from 'node:fs';",
        "import { execFileSync } from 'node:child_process';",
        `const ws = '/var/lib/forgia/impl-workspaces/${DEFAULT_ORG_ID}/${project.id}/${dropImplId}/${dropRepo.id}';`,
        `const gd = '/var/lib/forgia/files/impl-git/${DEFAULT_ORG_ID}/${project.id}/${dropImplId}/${dropRepo.id}';`,
        "mkdirSync(ws, { recursive: true });",
        "mkdirSync(gd, { recursive: true, mode: 0o700 });",
        "const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.test' };",
        "execFileSync('git', ['--git-dir', gd, '--work-tree', ws, 'init', '-b', 'main'], { env });",
        "writeFileSync(ws + '/f.txt', 'v1\\n');",
        "execFileSync('git', ['--git-dir', gd, '--work-tree', ws, 'add', 'f.txt'], { env });",
        "execFileSync('git', ['--git-dir', gd, '--work-tree', ws, 'commit', '-m', 'init'], { env });",
        "const base = execFileSync('git', ['--git-dir', gd, '--work-tree', ws, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();",
        "writeFileSync(ws + '/f.txt', 'v2\\n');",
        "const git=(...args)=>execFileSync('git',['--git-dir',gd,'--work-tree',ws,...args],{env,encoding:'utf8'});",
        "git('add','f.txt'); const tree=git('write-tree').trim();",
        "const diff=git('diff','--full-index',base,tree);",
        "git('diff','--check',base,tree);",
        "console.log(JSON.stringify({base,tree,diff}));",
      ].join(" "),
    ])
      .toString("utf8")
      .trim();
    const snapshot = JSON.parse(wsSetup) as {
      base: string;
      tree: string;
      diff: string;
    };
    assert.match(snapshot.base, /^[a-f0-9]{40,64}$/);
    assert.match(snapshot.diff, /\+v2/);
    const stats = {
      filesChanged: 1,
      insertions: 1,
      deletions: 1,
      files: [
        { path: "f.txt", insertions: 1, deletions: 1, status: "modified" },
      ],
      truncated: false,
      reviewTree: snapshot.tree,
      diffDigest: createHash("sha256").update(snapshot.diff).digest("hex"),
    };
    const artifactName = `diff-${dropRepoRowId}`;
    const artifact = encryptBytes(
      Buffer.from(snapshot.diff),
      "implementation-artifact",
      `${DEFAULT_ORG_ID}:${dropImplId}:${artifactName}`,
    );
    const artifactDir = `/var/lib/forgia/files/implementations/${DEFAULT_ORG_ID}/${dropImplId}`;
    const writeFixture = (path: string, bytes: Buffer | string) =>
      integrationExec(
        "forgia",
        [
          "node",
          "-e",
          "const fs=require('node:fs'); fs.writeFileSync(process.argv[1],fs.readFileSync(0),{mode:0o600})",
          path,
        ],
        bytes,
      );
    integrationExec("forgia", ["mkdir", "-p", artifactDir]);
    writeFixture(`${artifactDir}/${artifactName}.enc`, artifact);
    await db.query(
      `INSERT INTO forgia_implementation(
         id, project_id, owner_id, connection_id, connection_revision, system_revision,
         external_ticket_id, ticket_snapshot, branch_name, state, revision, current_phase,
         cycle_count, max_review_cycles, timeout_ms,
         workspace_retention_days, artifact_retention_pushed_days, artifact_retention_unpushed_days,
         default_provider, default_model, role_models, ai_exclusion_policy, workspace_status
       ) VALUES (
         $1, $2, $3, NULL, 0, 0,
         'DROP-1', $4::jsonb, $5, 'ready_for_review', 0, 'awaiting_user',
         1, 3, 120000,
         0, 0, 0,
         'openai', 'gpt-test', '{}'::jsonb, $6::jsonb, 'active'
       )`,
      [
        dropImplId,
        project.id,
        adminId,
        JSON.stringify({
          id: "DROP-1",
          title: "Push drop regression",
          description: "",
          status: "open",
          url: null,
          labels: [],
          metadata: {},
        }),
        branchDrop,
        JSON.stringify({
          version: 1,
          capturedAt: null,
          repositories: [
            {
              id: dropRepo.id,
              rules: capturedRules,
            },
          ],
        }),
      ],
    );
    await db.query(
      `INSERT INTO forgia_implementation_repo(
         id, implementation_id, repository_id, repository_name, repository_revision,
         base_branch, base_commit, push_state, diff_stats, has_diff_artifact,source_identity_hash
       ) VALUES ($1, $2, $3, 'impl-push-drops-fixture', 0, 'main', $4, 'pending',$5,true,(SELECT identity_hash FROM public.forgia_repository_key WHERE id=$3))`,
      [dropRepoRowId, dropImplId, dropRepo.id, snapshot.base, stats],
    );
    const implementationUrl = `/api/projects/${project.id}/implementations/${dropImplId}`;
    const workFile = `/var/lib/forgia/impl-workspaces/${DEFAULT_ORG_ID}/${project.id}/${dropImplId}/${dropRepo.id}/f.txt`;
    const preview = await admin.get(
      implementationUrl + "/diff?repositoryId=" + dropRepo.id,
    );
    assert.equal((await preview.json()).diff, snapshot.diff);
    // Keep the ID and worktree intact while changing the repository source.
    const requestApproval = () =>
      admin.post(implementationUrl, {
        data: { action: "push", revision: 0, confirmed: true },
      });
    await db.query(
      "UPDATE forgia_repository SET ai_exclusions=$2 WHERE id=$1",
      [dropRepo.id, JSON.stringify(["f.txt"])],
    );
    const restricted = await requestApproval();
    assert.equal(restricted.status(), 409, await restricted.text());
    await db.query(
      "UPDATE forgia_repository SET ai_exclusions='[]' WHERE id=$1",
      [dropRepo.id],
    );
    await db.query(
      "UPDATE forgia_repository SET reference_branch='develop',revision=revision+1 WHERE id=$1",
      [dropRepo.id],
    );
    const moved = await requestApproval();
    assert.equal(moved.status(), 409, await moved.text());
    await db.query(
      "UPDATE forgia_repository SET reference_branch='main',revision=revision+1 WHERE id=$1",
      [dropRepo.id],
    );
    const repoApi = `/api/projects/${project.id}/repositories/${dropRepo.id}`;
    const editRepo = async (revision: number, name: string, token: string) => {
      const response = await admin.put(repoApi, {
        data: {
          name: "impl-push-drops-fixture",
          url: `https://git-fixture:9443/${name}.git`,
          visibility: "private",
          username: "oauth2",
          token,
          credentialMode: "saved",
          referenceBranch: "main",
          revision,
        },
      });
      assert.equal(response.status(), 200, await response.text());
      const current = await db.query<{
        revision: number;
        token_encrypted: Buffer;
      }>("SELECT revision,token_encrypted FROM forgia_repository WHERE id=$1", [
        dropRepo.id,
      ]);
      assert.ok(current.rows[0]?.token_encrypted);
      assert.equal(current.rows[0].revision, revision + 1);
      return current.rows[0].revision;
    };
    const credentialRevision = await editRepo(
      2,
      "push-drops",
      "synthetic-first",
    );
    const rotated = await editRepo(
      credentialRevision,
      "push-drops",
      "synthetic-second",
    );
    await db.query(
      "UPDATE forgia_implementation SET latest_review=$2 WHERE id=$1",
      [
        dropImplId,
        JSON.stringify({
          verdict: "approved",
          summary: "previous review",
          findings: [],
          criteriaMet: true,
        }),
      ],
    );
    writeFixture(workFile, "after review\n");
    const changed = await requestApproval();
    assert.equal(changed.status(), 200, await changed.text());
    const blocked = await changed.json();
    assert.equal(blocked.state, "ready_for_review");
    assert.equal(blocked.lastErrorCode, "review-invalid");
    assert.equal(blocked.pendingPush, null);
    assert.equal(blocked.latestReview, null);
    assert.equal(blocked.repositories[0].diffStats, null);
    writeFixture(workFile, "v2\n");
    // A new review restores eligibility. Replaying the previous revision must still fail.
    const check = {
      jobId: randomUUID(),
      repositoryId: dropRepo.id,
      baseCommit: snapshot.base,
      tree: snapshot.tree,
      diffDigest: stats.diffDigest,
      kind: "git-diff-check",
      mode: "report",
      status: "passed",
      exitCode: 0,
      startedAt: new Date().toISOString(),
      durationMs: 1,
    };
    await db.query(
      "UPDATE forgia_implementation_repo SET diff_stats=$2,has_diff_artifact=true WHERE id=$1",
      [dropRepoRowId, { ...stats, patchCheck: check }],
    );
    // The summary is not enough until a matching checkpoint exists.
    const noProof = await admin.post(implementationUrl, {
      data: { action: "push", revision: blocked.revision, confirmed: true },
    });
    assert.equal(noProof.status(), 409);
    await db.query(
      `INSERT INTO forgia_implementation_checkpoint (id,implementation_id,job_id,seq,phase,status,payload)
       VALUES(gen_random_uuid(),$1,$2,1,'verify','completed',$3::jsonb)`,
      [dropImplId, check.jobId, JSON.stringify({ checks: [check] })],
    );
    assert.equal(
      (
        await admin.post(implementationUrl, {
          data: { action: "push", revision: 0, confirmed: true },
        })
      ).status(),
      409,
    );
    const dropPushResp = await admin.post(
      `/api/projects/${project.id}/implementations/${dropImplId}`,
      {
        data: {
          action: "push",
          revision: blocked.revision,
          confirmed: true,
        },
      },
    );
    assert.equal(dropPushResp.status(), 200, await dropPushResp.text());
    const dropPushBody = (await dropPushResp.json()) as {
      state: string;
      revision: number;
      pendingPush: { commitSha: string; repositoryId: string } | null;
    };
    assert.equal(dropPushBody.state, "uncertain");
    assert.ok(
      dropPushBody.pendingPush &&
        /^[a-f0-9]{40,64}$/.test(dropPushBody.pendingPush.commitSha),
    );
    assert.equal(dropPushBody.pendingPush.repositoryId, dropRepo.id);
    const binding = (
      await db.query(
        "SELECT payload FROM forgia_implementation_checkpoint WHERE implementation_id=$1 AND job_id=$2 AND phase='snapshot'",
        [dropImplId, check.jobId],
      )
    ).rows[0].payload;
    assert.deepEqual(binding, {
      commitSha: dropPushBody.pendingPush.commitSha,
      check,
    });
    const dropRepoAfter = (
      await db.query<{ push_state: string; last_error_code: string }>(
        "SELECT push_state, last_error_code FROM forgia_implementation_repo WHERE id=$1",
        [dropRepoRowId],
      )
    ).rows[0];
    assert.equal(dropRepoAfter?.push_state, "uncertain");
    assert.equal(dropRepoAfter?.last_error_code, "git-push-uncertain");
    assert.equal(
      (
        await db.query(
          "SELECT 1 FROM forgia_repository_activity WHERE repository_id=$1",
          [dropRepo.id],
        )
      ).rowCount,
      0,
    );
    const cleared = await admin.post(implementationUrl, {
      data: {
        action: "reconcile",
        revision: dropPushBody.revision,
        repositoryId: dropRepo.id,
        outcome: "notPushed",
      },
    });
    assert.equal(cleared.status(), 200, await cleared.text());
    const nextRevision = (await cleared.json()).revision;
    const retry = () =>
      admin.post(implementationUrl, {
        data: { action: "push", confirmed: true, revision: nextRevision },
      });
    const movedRevision = await editRepo(
      rotated,
      "new-destination",
      "synthetic-third",
    );
    assert.equal((await retry()).status(), 409);
    const restored = await editRepo(
      movedRevision,
      "push-drops",
      "synthetic-fourth",
    );
    assert.equal((await retry()).status(), 409);
    const disconnected = await admin.delete(repoApi, {
      data: { revision: restored },
    });
    assert.equal(disconnected.status(), 200, await disconnected.text());
    const reconnected = await admin.post(
      `/api/projects/${project.id}/repositories`,
      {
        data: {
          name: "relinked",
          url: "https://git-fixture:9443/push-drops.git",
          visibility: "public",
          username: "",
          token: "",
          credentialMode: "temporary",
          referenceBranch: "main",
        },
      },
    );
    assert.equal(reconnected.status(), 200, await reconnected.text());
    assert.notEqual((await reconnected.json()).id, dropRepo.id);
    assert.equal((await retry()).status(), 409);
  } finally {
    await db.query("DELETE FROM forgia_project WHERE client_id=$1", [
      client.id,
    ]);
    await db.query("DELETE FROM forgia_client WHERE id=$1", [client.id]);
  }

  // The web scheduler must not claim records from the concurrency fixtures.
  // This database lives on the test-only PostgreSQL tmpfs.
  const queueUrl = new URL(input.databaseUrl);
  if (queueUrl.pathname !== "/forgia_test")
    throw new Error("Missing integration database");
  await db.query("CREATE DATABASE forgia_queue_test");
  queueUrl.pathname = "/forgia_queue_test";
  await runImplementationsSubprocess({
    databaseUrl: queueUrl.href,
    adminId,
    authSecret: input.authSecret,
    bootstrapToken: input.bootstrapToken,
  });
}
