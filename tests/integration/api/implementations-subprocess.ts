import { measureClaims } from "./execution-contract";
import { verifyPreparationRecovery } from "./preparation-recovery";
import { captureImplementationPolicy } from "../../../server/domains/implementations/file-policy";
import {
  captureExclusionPolicy,
  exclusionFileRules,
} from "../../../server/domains/repositories/exclusions";
import { pinExecutionAccess } from "../../../server/domains/implementations/execution-access";
import assert from "node:assert/strict";
import { verifyLeaseFencing } from "./implementation-leases";
import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { access, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  closeDatabases,
  evictIdleOrganizationPools,
  getRootDatabase,
  getLockDatabase,
  configureConnectionResolver,
  getOrganizationDatabase,
  transaction,
} from "../../../server/lib/database";
import { upgradeDatabase } from "../../../server/lib/upgrade";
import { getContext } from "unctx";
import {
  configureOrganizationMigrations,
  initializeOrganization,
} from "../../../server/domains/organizations/schema";
import {
  encryptValue,
  repositoryIdentity,
} from "../../../server/lib/encryption";
import {
  readEncryptedDiffArtifact,
  writeEncryptedDiffArtifact,
} from "../../../server/domains/implementations/artifact-storage";
import { cleanupImplementations } from "../../../server/domains/implementations/cleanup";
import { listInterviews } from "../../../server/domains/interviews/store";
import { pushImplementation } from "../../../server/domains/implementations/push";
import { captureDiffSnapshots } from "../../../server/domains/implementations/review";
import {
  claimNextFairJob,
  executeClaimedJob,
  recoverExpiredLeases,
  recoverStaleImplementations,
} from "../../../server/domains/implementations/scheduler";
import {
  updateImplementationBranch,
  cancelImplementation,
  followupImplementation,
  deleteImplementation,
  resumeImplementation,
} from "../../../server/domains/implementations/service";
import {
  listImplementations,
  getImplementationDetail,
  type StoredImplementationRepoRow,
} from "../../../server/domains/implementations/store";
import { implementationWorkspacePath } from "../../../server/domains/repositories/git-workspace";

if (new URL(process.env.DATABASE_URL!).pathname !== "/forgia_queue_test")
  throw new Error("Use only the isolated test database");
const orgId = process.env.TEST_ORG_ID!;
const adminId = process.env.TEST_ADMIN_ID!;
const filesDir = process.env.FORGIA_FILES_DIR!;
process.env.FORGIA_REPOS_DIR = join(filesDir, "synced-repos");
configureConnectionResolver((url) => url);
getContext("nitro-app").set({
  event: {
    context: {
      organization: { id: orgId, schema_name: "organization_default" },
    },
  },
});
const db = getOrganizationDatabase(orgId, "organization_default");

async function initializeQueueFixture() {
  const directory = "server/database/migrations";
  const files = (await readdir(directory))
    .filter((name) => name.endsWith(".sql"))
    .sort();
  const migrations = await Promise.all(
    files.map(async (name) => ({
      name,
      sql: await readFile(join(directory, name), "utf8"),
    })),
  );
  configureOrganizationMigrations(migrations);
  await upgradeDatabase(getRootDatabase(), migrations);
  await db.query(
    'INSERT INTO public."user"(id,name,email,"isAdmin","twoFactorEnabled") VALUES($1,$2,$3,true,true)',
    [adminId, "Queue fixture", "queue@fixture.test"],
  );
  await db.query(
    "INSERT INTO public.forgia_organization_member(organization_id,person_id,is_admin) VALUES($1,$2,true) ON CONFLICT DO NOTHING",
    [orgId, adminId],
  );
}

async function assertRecoveryIndex(pool: ReturnType<typeof getRootDatabase>) {
  const index = await pool.query(
    `SELECT indisvalid, indisready, indpred IS NOT NULL AS partial
     FROM pg_index WHERE indrelid='forgia_implementation'::regclass
       AND indexrelid=to_regclass('forgia_implementation_recovery_idx')`,
  );
  assert.deepEqual(
    index.rows,
    [{ indisvalid: true, indisready: true, partial: true }],
    "missing recovery index in tenant",
  );
}

async function verifyExecutionUpgrade() {
  const [migration, recovery] = await Promise.all([
    readFile(
      "server/database/migrations/066_implementation_execution_access.sql",
      "utf8",
    ),
    readFile(
      "server/database/migrations/067_implementation_recovery_index.sql",
      "utf8",
    ),
  ]);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    // Expose only temporary pre-upgrade tables in this session.
    await client.query(`SET LOCAL search_path=pg_temp;
   CREATE TEMP TABLE forgia_ai_connection(owner_id text,provider text,revision integer);
   CREATE TEMP TABLE forgia_project(id uuid,client_id uuid);
   CREATE TEMP TABLE forgia_implementation(project_id uuid,owner_id text,state text, updated_at timestamptz DEFAULT now());
   INSERT INTO forgia_project VALUES(gen_random_uuid(),gen_random_uuid());
   INSERT INTO forgia_ai_connection VALUES('a','openai',3),('b','openai',3);
   INSERT INTO forgia_implementation(project_id,owner_id,state) SELECT p.id,t.owner,t.state
   FROM forgia_project p CROSS JOIN (VALUES('a','queued'),('b','running'),('c','paused')) t(owner,state);
   SAVEPOINT interrupted`);
    await client.query(migration);
    await client.query(recovery);
    await client.query("ROLLBACK TO interrupted");
    assert.equal(
      (
        await client.query(
          "SELECT to_regclass('pg_temp.forgia_implementation_recovery_idx') AS idx",
        )
      ).rows[0].idx,
      null,
    );
    await client.query(migration);
    await client.query(recovery);
    const grants = await client.query(`
     SELECT i.state,i.execution_client_id=p.client_id AS bound,
       i.execution_connections->>'openai'=c.connection_instance::text||':3' AS pinned
     FROM forgia_implementation i JOIN forgia_project p ON p.id=i.project_id
     LEFT JOIN forgia_ai_connection c ON c.owner_id=i.owner_id ORDER BY i.owner_id`);
    assert.deepEqual(grants.rows, [
      { state: "queued", bound: true, pinned: true },
      { state: "running", bound: true, pinned: true },
      { state: "paused", bound: null, pinned: null },
    ]);
    assert.equal(
      (
        await client.query(
          "SELECT count(DISTINCT connection_instance)::int AS identities FROM forgia_ai_connection",
        )
      ).rows[0].identities,
      2,
    );
  } finally {
    await client.query("ROLLBACK").finally(() => client.release());
  }
}

async function claimInAnotherProcess(
  workers = 1,
  orgLimit = 2,
  userLimit = 2,
  projectLimit = 2,
) {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", process.argv[1]!, "--claim"],
    {
      timeout: 15000,
      env: {
        ...process.env,
        FORGIA_IMPL_WORKERS: String(workers),
        FORGIA_IMPL_MAX_CONCURRENT_PER_ORG: String(orgLimit),
        FORGIA_IMPL_MAX_CONCURRENT_PER_USER: String(userLimit),
        FORGIA_IMPL_MAX_CONCURRENT_PER_PROJECT: String(projectLimit),
      },
    },
  );
  return stdout.trim() || null;
}

async function verifyAdmission(projectId: string) {
  const ids = await Promise.all([
    insertImpl(projectId, { state: "paused" }),
    insertImpl(projectId, { state: "paused" }),
  ]);
  async function resume(id: string, suffix = "") {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["--import", "tsx", process.argv[1]!, "--resume", projectId, id],
      {
        timeout: 15000,
        env: {
          ...process.env,
          FORGIA_IMPL_SCHEDULER_ENABLED: "false",
          ["FORGIA_IMPL_MAX_OUTSTANDING" + suffix]: "1",
        },
      },
    );
    return stdout.trim();
  }
  const results = await Promise.all(ids.map((id) => resume(id)));
  assert.deepEqual([...results].sort(), ["accepted", "limited"]);
  const accepted = ids[results.indexOf("accepted")]!;
  const limited = ids[results.indexOf("limited")]!;
  const snapshot = async () =>
    (
      await db.query(
        `SELECT state,revision,
       (SELECT count(*)::int FROM forgia_implementation_message WHERE implementation_id=$1) AS messages,
       (SELECT count(*)::int FROM public.forgia_implementation_job WHERE implementation_id=$1) AS jobs
     FROM forgia_implementation WHERE id=$1`,
        [limited],
      )
    ).rows[0];
  const original = { state: "paused", revision: 0, messages: 0, jobs: 0 };
  assert.deepEqual(await snapshot(), original);
  assert.equal(await resume(limited, "_PER_PROJECT"), "limited");
  const claim = await claimNextFairJob();
  assert.equal(claim?.implementation_id, accepted);
  assert.equal(await resume(limited, "_PER_ORG"), "limited");
  await cancelImplementation(adminId, projectId, accepted, 1);
  // Cancellation is not acknowledgement. The running lease still owns capacity.
  assert.equal(await resume(limited, "_PER_USER"), "limited");
  assert.deepEqual(await snapshot(), original);
  await db.query(
    "UPDATE public.forgia_implementation_job SET lease_expires_at=now()-interval '1 second' WHERE id=$1",
    [claim!.id],
  );
  await recoverExpiredLeases();
  assert.equal(await resume(limited), "accepted");
  await cancelImplementation(adminId, projectId, limited, 1);
}
const BASE_SHA = "a".repeat(40);
const EMPTY_POLICY = JSON.stringify({
  version: 1,
  capturedAt: null,
  repositories: [],
});
const TICKET = JSON.stringify({
  id: "T-1",
  title: "Regression ticket",
  description: "Test",
  status: "open",
  url: null,
  labels: [],
  metadata: {},
});

async function insertImpl(
  projectId: string,
  opts: {
    branchName?: string;
    state?: string;
    phase?: string;
    workspaceStatus?: string;
    workspaceExpireAt?: Date | null;
    pendingPush?: Record<string, unknown> | null;
    updatedAt?: string | null;
  } = {},
  database = db,
) {
  const id = randomUUID();
  await database.query(
    `INSERT INTO forgia_implementation(
       id, project_id, owner_id, connection_id, connection_revision, system_revision,
       external_ticket_id, ticket_snapshot, branch_name, state, revision, current_phase,
       cycle_count, max_review_cycles, timeout_ms,
       workspace_retention_days, artifact_retention_pushed_days, artifact_retention_unpushed_days,
       default_provider, default_model, role_models, ai_exclusion_policy,
       workspace_status, workspace_expire_at, pending_push, updated_at
     ) VALUES (
       $1, $2, $3, NULL, 0, 0,
       'T-1', $4::jsonb, $5, $6, 0, $7,
       0, 3, 120000,
       0, 0, 0,
       'openai', 'gpt-test', '{}'::jsonb, $8::jsonb,
       $9, $10, $11::jsonb, COALESCE($12::timestamptz, now())
     )`,
    [
      id,
      projectId,
      adminId,
      TICKET,
      opts.branchName ?? `forgia/reg-${id.slice(0, 8)}`,
      opts.state ?? "queued",
      opts.phase ?? "supervisor",
      EMPTY_POLICY,
      opts.workspaceStatus ?? "active",
      opts.workspaceExpireAt ?? null,
      opts.pendingPush ? JSON.stringify(opts.pendingPush) : null,
      opts.updatedAt ?? null,
    ],
  );
  return id;
}

async function insertRepoRow(
  implId: string,
  repositoryId: string,
  opts: { name?: string; baseCommit?: string; pushState?: string } = {},
) {
  const rowId = randomUUID();
  await db.query(
    `INSERT INTO forgia_implementation_repo(
       id, implementation_id, repository_id, repository_name, repository_revision,
       base_branch, base_commit, push_state, source_identity_hash
     ) VALUES ($1, $2, $3, $4, 0, 'main', $5, $6,(SELECT identity_hash FROM public.forgia_repository_key WHERE id=$3))`,
    [
      rowId,
      implId,
      repositoryId,
      opts.name ?? "reg-repo",
      opts.baseCommit ?? BASE_SHA,
      opts.pushState ?? "pending",
    ],
  );
  return rowId;
}

async function insertJob(
  projectId: string,
  implId: string,
  opts: {
    kind?: string;
    organizationId?: string;
    state?: string;
    attempts?: number;
    maxAttempts?: number;
    cancelRequested?: boolean;
    leaseToken?: string | null;
    leaseExpiresAt?: Date | null;
    timeoutMs?: number;
    deadlineAt?: Date;
    createdAt?: Date | null;
  } = {},
) {
  const id = randomUUID();
  await db.query(
    `INSERT INTO public.forgia_implementation_job(
       id, organization_id, project_id, implementation_id, owner_id,
       kind, state, attempts, max_attempts, cancel_requested,
       lease_token, lease_expires_at, timeout_ms, deadline_at, created_at
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6, $7, $8, $9, $10,
       $11, $12, $13, $14, COALESCE($15::timestamptz, now())
     )`,
    [
      id,
      opts.organizationId ?? orgId,
      projectId,
      implId,
      adminId,
      opts.kind ?? "initial",
      opts.state ?? "queued",
      opts.attempts ?? 0,
      opts.maxAttempts ?? 3,
      opts.cancelRequested ?? false,
      opts.leaseToken ?? null,
      opts.leaseExpiresAt ?? null,
      opts.timeoutMs ?? 120000,
      opts.deadlineAt ?? new Date(Date.now() + 30 * 86400_000),
      opts.createdAt ?? null,
    ],
  );
  return id;
}

async function prepareWorktree(
  projectId: string,
  repoId: string,
  diffImpl: string,
  protectedFiles = false,
) {
  const diffRepoRow = await insertRepoRow(diffImpl, repoId);
  const resource = protectedFiles ? randomUUID() : null;
  const diffWs = implementationWorkspacePath(
    orgId,
    projectId,
    diffImpl,
    repoId,
    null,
    resource,
  );
  const diffGit = join(
    filesDir,
    "impl-git",
    orgId,
    projectId,
    diffImpl,
    ...(resource ? ["resources", resource] : []),
    repoId,
  );
  await mkdir(diffWs, { recursive: true });
  await mkdir(diffGit, { recursive: true, mode: 0o700 });
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.invalid",
  };
  assert.equal(
    spawnSync(
      "git",
      ["--git-dir", diffGit, "--work-tree", diffWs, "init", "-b", "main"],
      { env: gitEnv },
    ).status,
    0,
  );
  await writeFile(join(diffWs, "a.txt"), "base\n");
  if (protectedFiles) {
    await mkdir(join(diffWs, "nested/private"), { recursive: true });
    await writeFile(join(diffWs, ".env"), "synthetic-redacted");
    await writeFile(join(diffWs, ".forgiaignore"), "nested/private/\n");
    await writeFile(join(diffWs, "nested/private/token"), "synthetic-redacted");
    await writeFile(join(diffWs, "restricted.dat"), "synthetic-redacted");
  }
  assert.equal(
    spawnSync(
      "git",
      ["--git-dir", diffGit, "--work-tree", diffWs, "add", "-f", "."],
      { env: gitEnv },
    ).status,
    0,
  );
  assert.equal(
    spawnSync(
      "git",
      ["--git-dir", diffGit, "--work-tree", diffWs, "commit", "-m", "base"],
      { env: gitEnv },
    ).status,
    0,
  );
  const realBase = spawnSync(
    "git",
    ["--git-dir", diffGit, "--work-tree", diffWs, "rev-parse", "HEAD"],
    { encoding: "utf8" },
  ).stdout.trim();
  await db.query(
    "UPDATE forgia_implementation_repo SET base_commit=$2,workspace_resource=$3 WHERE id=$1",
    [diffRepoRow, realBase, resource],
  );
  return { diffWs, diffRepoRow, realBase, resource };
}

// A worker can be waiting on its coordinator when an otherwise healthy
// server expires the pool's idle connection. Only these test sessions change.
async function verifyDatabaseDisconnects() {
  const pools = [
    db,
    getOrganizationDatabase(orgId, "organization_default"),
    getLockDatabase(),
  ];
  for (const pool of pools) {
    const idle = await pool.connect();
    const removed = new Promise<void>((resolve) =>
      idle.once("end", () => resolve()),
    );
    await idle.query("SET idle_session_timeout = '150ms'");
    idle.release();
    await removed;
    const fresh = await pool.query("SELECT current_database() AS name");
    assert.equal(fresh.rows[0].name, "forgia_queue_test");
  }
  const key = randomUUID();
  await assert.rejects(
    transaction(async (client) => {
      const closed = new Promise<void>((resolve) =>
        client.once("end", () => resolve()),
      );
      await client.query(
        "SET LOCAL idle_in_transaction_session_timeout = '150ms'",
      );
      await client.query(
        "INSERT INTO forgia_client(id,name) VALUES($1,'Rolled back')",
        [key],
      );
      await closed;
      await client.query("SELECT 1");
    }, db),
    /connection|queryable|closed|terminated/i,
  );
  assert.equal(
    (await db.query("SELECT id FROM forgia_client WHERE id=$1", [key]))
      .rowCount,
    0,
  );
}

async function verifyListPages(clientId: string) {
  const projectId = randomUUID();
  await db.query(
    "INSERT INTO forgia_project(id,client_id,name,description) VALUES($1,$2,'Lists','')",
    [projectId, clientId],
  );
  await db.query(
    "INSERT INTO forgia_project_person(project_id,person_id,direct,is_project_admin) VALUES($1,$2,true,true)",
    [projectId, adminId],
  );
  const connection = randomUUID(),
    other = randomUUID(),
    system = randomUUID();
  await db.query(
    "INSERT INTO forgia_ticketing_system(id,provider,name,url) VALUES($1,'redmine','Lists','https://example.test/')",
    [system],
  );
  await db.query(
    "INSERT INTO forgia_ticketing_connection(id,project_id,system_id,external_project) VALUES($1,$3,$4,'first'),($2,$3,$4,'second')",
    [connection, other, projectId, system],
  );
  await db.query(
    `INSERT INTO forgia_interview(id,project_id,owner_id,connection_id,connection_revision,system_revision,mode,topic,provider,model,state,ai_exclusion_policy,updated_at)
SELECT gen_random_uuid(),$1,$2,CASE WHEN n=0 THEN $4::uuid ELSE $3::uuid END,0,0,'new','Interview '||n,'openai','fixture',
CASE WHEN n<=1 THEN 'uncertain' ELSE 'published' END,'{}',CASE WHEN n=1 THEN now()-interval '1 hour' ELSE now() END FROM generate_series(0,51) n`,
    [projectId, adminId, connection, other],
  );
  const queued = await insertImpl(projectId, {
    state: "queued",
    branchName: "forgia/old-task",
  });
  for (let n = 0; n < 100; n++)
    await insertImpl(projectId, { state: "pushed", phase: "done" });
  await db.query(
    "UPDATE forgia_implementation SET updated_at=date_trunc('hour',now()) WHERE project_id=$1 AND id<>$2",
    [projectId, queued],
  );
  await db.query(
    "UPDATE forgia_implementation SET updated_at=now()-interval '2 hours' WHERE id=$1",
    [queued],
  );

  const interviews = await listInterviews(adminId, projectId, connection, {
    page: 2,
    pageSize: 50,
  });
  const implementations = await listImplementations(adminId, projectId, orgId, {
    page: 2,
    pageSize: 100,
  });
  assert.deepEqual(
    [
      interviews.items.some((item) => item.state === "uncertain"),
      implementations.items.some((item) => item.id === queued),
    ],
    [true, true],
  );
  assert.equal(interviews.total, 51);
  assert.equal(implementations.total, 101);
  const filtered = await listInterviews(adminId, projectId, connection, {
    states: ["uncertain", "ready"],
  });
  assert.equal(filtered.total, 1);
  assert.equal(filtered.scopeTotal, 51);
  assert.equal(filtered.items[0]?.title, "Interview 1");
  const found = await listImplementations(adminId, projectId, orgId, {
    q: "OLD-task",
    states: ["queued", "paused"],
  });
  assert.equal(found.total, 1);
  assert.equal(found.items[0]?.id, queued);
  const seen = new Set<string>();
  for (let page = 1; page <= 5; page++) {
    const batch = await listImplementations(adminId, projectId, orgId, {
      page,
      pageSize: 20,
      states: ["pushed"],
    });
    assert.equal(batch.total, 100);
    for (const item of batch.items) seen.add(item.id);
  }
  assert.equal(seen.size, 100);
}

async function main() {
  const clientId = randomUUID();
  const projectId = randomUUID();
  const repoId = randomUUID();
  try {
    await db.query("INSERT INTO forgia_client(id, name) VALUES($1, $2)", [
      clientId,
      "Impl Reg Client",
    ]);
    await db.query(
      "INSERT INTO forgia_project(id, client_id, name, description) VALUES($1, $2, $3, '')",
      [projectId, clientId, "Impl Reg Project"],
    );
    await db.query(
      "INSERT INTO forgia_project_person(project_id, person_id, direct, is_project_admin) VALUES($1, $2, true, true)",
      [projectId, adminId],
    );
    await db.query(
      "INSERT INTO public.forgia_repository_key(id, organization_id, identity_hash) VALUES($1, $2, $3)",
      [repoId, orgId, repositoryIdentity("https://git-fixture:9443/public")],
    );
    await db.query(
      `INSERT INTO forgia_repository(id, project_id, name, url_encrypted, visibility, username, token_encrypted, reference_branch, revision)
       VALUES ($1, $2, 'public-reg', $3, 'public', '', NULL, 'main', 0)`,
      [
        repoId,
        projectId,
        encryptValue(
          "https://git-fixture:9443/public.git",
          "git-url",
          `${orgId}:${repoId}`,
        ),
      ],
    );

    await db.query(
      "UPDATE forgia_repository SET ai_exclusions=$2 WHERE id=$1",
      [repoId, JSON.stringify(["restricted.dat"])],
    );
    const contenders = await Promise.all([
      insertImpl(projectId, { state: "paused" }),
      insertImpl(projectId, { state: "paused" }),
    ]);
    const branchName = "forgia/contested";
    const rename = (id: string) =>
      updateImplementationBranch(adminId, projectId, id, {
        action: "updateBranch",
        branchName,
        revision: 0,
      });
    const attempts = await Promise.allSettled(contenders.map(rename));
    assert.equal(
      attempts.filter((result) => result.status === "fulfilled").length,
      1,
    );
    const loser = attempts.findIndex(
      (result) =>
        result.status === "rejected" && result.reason.statusCode === 409,
    );
    assert.ok(loser >= 0);
    await db.query(
      "UPDATE forgia_implementation SET external_ticket_id='T-2' WHERE id=$1",
      [contenders[loser]],
    );
    await rename(contenders[loser]!);

    await verifyLeaseFencing(db, projectId, repoId, async () => {
      const impl = await insertImpl(projectId);
      const { diffWs, diffRepoRow, resource } = await prepareWorktree(
        projectId,
        repoId,
        impl,
        true,
      );
      const connection = await db.connect();
      try {
        const policy = await captureImplementationPolicy(
          connection,
          projectId,
          await captureExclusionPolicy(connection, projectId, [repoId]),
          new Map([[repoId, await exclusionFileRules(diffWs)]]),
        );
        await connection.query(
          "UPDATE forgia_implementation SET ai_exclusion_policy=$2 WHERE id=$1",
          [impl, JSON.stringify(policy)],
        );
      } finally {
        connection.release();
      }
      await pinExecutionAccess(db, projectId, impl);
      return {
        impl,
        job: await insertJob(projectId, impl),
        resource,
        workspace: diffWs,
        link: diffRepoRow,
      };
    });

    // 1. Regression (Sol #4): queue wait does not consume timeout_ms; deadline starts on first claim (attempts=0) only.
    const sol4Impl = await insertImpl(projectId, { state: "queued" });
    const sol4Job = await insertJob(projectId, sol4Impl, {
      state: "queued",
      attempts: 0,
      timeoutMs: 120_000,
      deadlineAt: new Date(Date.now() + 30 * 86400_000),
      createdAt: new Date("2020-01-01T00:00:00.000Z"),
    });
    const firstClaim = await claimNextFairJob();
    assert.ok(
      firstClaim && firstClaim.id === sol4Job,
      "expected sol4Job to be claimed",
    );
    const firstDeltaMs =
      new Date(firstClaim.deadline_at).getTime() - Date.now();
    assert.ok(
      firstDeltaMs > 60_000 && firstDeltaMs < 150_000,
      `expected deadline_at ~120s from claim, got ${firstDeltaMs}ms`,
    );
    const retryDeadline = new Date(Date.now() + 90_000);
    await db.query(
      "UPDATE public.forgia_implementation_job SET state='queued', lease_token=NULL, lease_expires_at=NULL, deadline_at=$2 WHERE id=$1",
      [sol4Job, retryDeadline],
    );
    const secondClaim = await claimNextFairJob();
    assert.ok(
      secondClaim && secondClaim.id === sol4Job && secondClaim.attempts === 2,
    );
    assert.ok(
      Math.abs(
        new Date(secondClaim.deadline_at).getTime() - retryDeadline.getTime(),
      ) < 2000,
      "retry claim (attempts > 0) must preserve original deadline_at",
    );
    await db.query(
      "UPDATE public.forgia_implementation_job SET state='completed', lease_token=NULL, lease_expires_at=NULL WHERE id=$1",
      [sol4Job],
    );

    // A real queue write error must also roll back tenant rows, revisions, messages and cleanup.
    const rejected = await insertImpl(projectId, { state: "paused" });
    const active = await insertImpl(projectId, { state: "queued" });
    const activeJob = await insertJob(projectId, active, {
      state: "running",
      leaseToken: randomUUID(),
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });
    await db.query(
      "INSERT INTO forgia_implementation_cleanup(implementation_id,project_id,clean_workspace,clean_session,clean_artifacts,requested_at,next_attempt_at) VALUES($1,$2,false,true,true,now(),now()+interval '1 day')",
      [rejected, projectId],
    );
    const beforeFailure = async () =>
      (
        await db.query(
          `SELECT i.id, i.state, i.revision,
            (SELECT count(*) FROM forgia_implementation_message m WHERE m.implementation_id=i.id) AS messages,
            (SELECT count(*) FROM forgia_implementation_cleanup c WHERE c.implementation_id=i.id) AS cleanups
       FROM forgia_implementation i WHERE i.id=ANY($1::uuid[]) ORDER BY i.id`,
          [[rejected, active]],
        )
      ).rows;
    const before = await beforeFailure();
    await db.query(`ALTER TABLE public.forgia_implementation_job ADD CONSTRAINT fixture_queue_error
      CHECK (kind NOT IN ('resume','followup') AND NOT cancel_requested) NOT VALID`);
    try {
      await assert.rejects(
        resumeImplementation(adminId, projectId, rejected, {
          action: "resume",
          revision: 0,
        }),
        { code: "23514" },
      );
      assert.deepEqual(await beforeFailure(), before);
      await assert.rejects(
        followupImplementation(adminId, projectId, rejected, {
          action: "followup",
          revision: 0,
          message: "Synthetic follow-up",
        }),
        { code: "23514" },
      );
      assert.deepEqual(await beforeFailure(), before);
      await assert.rejects(
        cancelImplementation(adminId, projectId, active, 0),
        { code: "23514" },
      );
      assert.deepEqual(await beforeFailure(), before);
      await assert.rejects(
        deleteImplementation(adminId, projectId, active, 0),
        { code: "23514" },
      );
      assert.deepEqual(await beforeFailure(), before);
    } finally {
      await db.query(
        "ALTER TABLE public.forgia_implementation_job DROP CONSTRAINT fixture_queue_error",
      );
    }
    await db.query(
      "UPDATE public.forgia_implementation_job SET state='cancelled',lease_token=NULL,lease_expires_at=NULL WHERE id=$1",
      [activeJob],
    );
    await db.query(
      "UPDATE forgia_implementation SET state='cancelled' WHERE id=$1",
      [active],
    );

    // Two independent claim transactions compete for the last installation slot.
    const queuedIds = await Promise.all(
      Array.from({ length: 24 }, () =>
        insertImpl(projectId, { phase: "prepare" }),
      ),
    );
    const jobs = await Promise.all(
      queuedIds.map((id) => insertJob(projectId, id)),
    );
    const claims = await Promise.all([
      claimInAnotherProcess(),
      claimInAnotherProcess(),
    ]);
    assert.equal(claims.filter(Boolean).length, 1);
    assert.equal(await claimNextFairJob(), null);
    const running = claims.find((claim) => !!claim)!;
    assert.ok(jobs.includes(running));
    // With another installation slot, each independent budget still applies.
    assert.equal(await claimInAnotherProcess(2, 1, 2), null);
    assert.equal(await claimInAnotherProcess(2, 2, 1), null);
    assert.equal(await claimInAnotherProcess(2, 2, 2, 1), null);
    // A project at its ceiling must not block a newer job in another
    // project of the same tenant, even when both belong to the same owner.
    const availableProject = randomUUID();
    await db.query(
      "INSERT INTO forgia_project(id,client_id,name,description) VALUES($1,$2,'Available project','')",
      [availableProject, clientId],
    );
    const availableImpl = await insertImpl(availableProject, {
      phase: "prepare",
    });
    const availableJob = await insertJob(availableProject, availableImpl);
    // Below the cap, project load does not rank otherwise equal work.
    // The older candidate in the busy project wins even with an idle peer.
    const olderImpl = await insertImpl(projectId, { phase: "prepare" });
    const older = await insertJob(projectId, olderImpl, {
      createdAt: new Date(0),
    });
    assert.equal(await claimInAnotherProcess(2, 2, 2, 2), older);
    assert.equal(await claimInAnotherProcess(2, 2, 2, 2), null);
    await db.query(
      "UPDATE public.forgia_implementation_job SET state='completed',lease_token=NULL,lease_expires_at=NULL WHERE id=$1",
      [older],
    );
    await db.query(
      "UPDATE forgia_implementation SET state='paused' WHERE id=$1",
      [olderImpl],
    );
    assert.equal(await claimInAnotherProcess(2, 2, 2, 1), availableJob);
    await db.query(
      "UPDATE public.forgia_implementation_job SET state='completed',lease_token=NULL,lease_expires_at=NULL WHERE id=$1",
      [availableJob],
    );
    await db.query(
      "UPDATE forgia_implementation SET state='paused' WHERE id=$1",
      [availableImpl],
    );
    const otherOrg = randomUUID();
    const otherSchema = "organization_" + otherOrg.replaceAll("-", "");
    await transaction(async (client) => {
      await client.query(
        "INSERT INTO public.forgia_organization(id,schema_name) VALUES($1,$2)",
        [otherOrg, otherSchema],
      );
      await initializeOrganization(
        client,
        otherOrg,
        otherSchema,
        "Other tenant",
      );
    }, db);
    const otherDb = getOrganizationDatabase(otherOrg, otherSchema);
    await assertRecoveryIndex(otherDb);
    await otherDb.query(
      "INSERT INTO forgia_client(id,name) VALUES($1,'Other client')",
      [clientId],
    );
    await otherDb.query(
      "INSERT INTO forgia_project(id,client_id,name,description) VALUES($1,$2,'Other project','')",
      [projectId, clientId],
    );
    const otherImpl = await insertImpl(
      projectId,
      { phase: "prepare" },
      otherDb,
    );
    const otherJob = await insertJob(projectId, otherImpl, {
      organizationId: otherOrg,
    });
    assert.equal(await claimInAnotherProcess(2, 1, 1, 1), otherJob);
    const activeOrgs = await db.query(
      "SELECT DISTINCT organization_id FROM public.forgia_implementation_job WHERE state='running'",
    );
    assert.deepEqual(
      new Set(activeOrgs.rows.map((row) => row.organization_id)),
      new Set([orgId, otherOrg]),
    );
    await db.query(
      "UPDATE public.forgia_implementation_job SET state='completed',lease_token=NULL,lease_expires_at=NULL WHERE id=$1",
      [otherJob],
    );
    await otherDb.query(
      "UPDATE forgia_implementation SET state='paused' WHERE id=$1",
      [otherImpl],
    );
    await db.query(
      "UPDATE public.forgia_implementation_job SET state='completed',lease_token=NULL,lease_expires_at=NULL WHERE id=$1",
      [running],
    );
    // Independent schedulers share PostgreSQL. Contention may return null
    // immediately (try-lock). Even when both tenants have a backlog, a newer
    // job in the less busy tenant must precede the older second claim.
    const extra = await Promise.all(
      Array.from({ length: 4 }, async () => {
        const id = await insertImpl(projectId, { phase: "prepare" }, otherDb);
        return insertJob(projectId, id, { organizationId: otherOrg });
      }),
    );
    const secondOwner = randomUUID();
    await db.query(
      'INSERT INTO public."user"(id,name,email,"isAdmin","twoFactorEnabled") VALUES($1,$2,$3,true,true)',
      [secondOwner, "Second scheduler owner", "second@fixture.test"],
    );
    await db.query(
      "INSERT INTO public.forgia_organization_member(organization_id,person_id,is_admin) VALUES($1,$2,true) ON CONFLICT DO NOTHING",
      [orgId, secondOwner],
    );
    const newer = jobs.filter((id) => id !== running).slice(-2);
    await db.query(
      "UPDATE public.forgia_implementation_job SET owner_id=$1,created_at=now()+interval '1 minute' WHERE id=ANY($2::uuid[])",
      [secondOwner, newer],
    );
    await db.query(
      "UPDATE forgia_implementation SET owner_id=$1 WHERE id IN (SELECT implementation_id FROM public.forgia_implementation_job WHERE id=ANY($2::uuid[]))",
      [secondOwner, newer],
    );
    const claimed = new Set([running, otherJob]);
    for (let wave = 0; wave < 2; wave++) {
      const contenders = await Promise.all(
        Array.from({ length: 4 }, () => claimInAnotherProcess(3, 3, 3, 3)),
      );
      const winners = contenders.filter((id): id is string => !!id);
      assert.ok(winners.length >= 1 && winners.length <= 3);
      // A new scheduler tick may fill slots skipped while the lock was held.
      while (winners.length < 3) {
        const id = await claimInAnotherProcess(3, 3, 3, 3);
        assert.ok(id);
        winners.push(id);
      }
      const leases = await db.query(
        "SELECT id,lease_token,attempts FROM public.forgia_implementation_job WHERE state='running'",
      );
      assert.equal(leases.rowCount, 3);
      assert.equal(new Set(leases.rows.map((r) => r.lease_token)).size, 3);
      assert.ok(
        leases.rows.every(
          (r) => r.attempts === 1 && r.lease_token && winners.includes(r.id),
        ),
      );
      assert.equal(winners.filter((id) => extra.includes(id)).length, 1);
      assert.equal(winners.filter((id) => jobs.includes(id)).length, 2);
      assert.equal(winners.filter((id) => newer.includes(id)).length, 1);
      for (const id of winners) {
        assert.ok(!claimed.has(id));
        claimed.add(id);
      }
      await db.query(
        "UPDATE public.forgia_implementation_job SET state='completed',lease_token=NULL,lease_expires_at=NULL WHERE id=ANY($1::uuid[])",
        [winners],
      );
    }
    await db.query(
      "UPDATE public.forgia_implementation_job SET state='cancelled' WHERE id=ANY($1::uuid[]) AND state='queued'",
      [extra],
    );
    const next = await claimNextFairJob();
    assert.ok(next && jobs.includes(next.id) && !claimed.has(next.id));
    await db.query(
      "UPDATE public.forgia_implementation_job SET state='completed',lease_token=NULL,lease_expires_at=NULL WHERE id=$1",
      [next.id],
    );
    await db.query(
      "UPDATE forgia_implementation SET state='paused' WHERE id=ANY($1::uuid[])",
      [queuedIds],
    );

    await db.query(
      "UPDATE public.forgia_implementation_job SET state='cancelled' WHERE id=ANY($1::uuid[]) AND state='queued'",
      [jobs],
    );
    await verifyAdmission(projectId);
    const sample = await Promise.all(
      Array.from({ length: 40 }, async () =>
        insertJob(projectId, await insertImpl(projectId, { phase: "prepare" })),
      ),
    );
    const measured = await promisify(execFile)(
      process.execPath,
      ["--import", "tsx", process.argv[1]!, "--measure", ...sample],
      {
        timeout: 15000,
        env: {
          ...process.env,
          FORGIA_IMPL_WORKERS: "5",
          FORGIA_IMPL_MAX_CONCURRENT_PER_USER: "5",
          FORGIA_IMPL_MAX_CONCURRENT_PER_PROJECT: "5",
          FORGIA_IMPL_MAX_CONCURRENT_PER_ORG: "5",
        },
      },
    );
    process.stdout.write(measured.stdout);
    await db.query(
      "UPDATE forgia_implementation SET state='paused' WHERE id IN (SELECT implementation_id FROM public.forgia_implementation_job WHERE id=ANY($1::uuid[]))",
      [sample],
    );
    const preparation = await insertImpl(projectId);
    await insertRepoRow(preparation, repoId);
    await insertJob(projectId, preparation);
    await verifyPreparationRecovery(db, preparation, repoId);

    // 2. Regression (Sol #6): getImplementationDetail returns newest N items in ascending order with cursor pagination.
    const sol6Impl = await insertImpl(projectId, { state: "paused" });
    const sol6Job = await insertJob(projectId, sol6Impl, {
      state: "completed",
    });
    for (let seq = 1; seq <= 5; seq++) {
      await db.query(
        "INSERT INTO forgia_implementation_message(id, implementation_id, seq, role, cycle, kind, content, metadata) VALUES($1,$2,$3,'system',0,'status',$4,'{}'::jsonb)",
        [randomUUID(), sol6Impl, seq, `msg-${seq}`],
      );
    }
    for (let seq = 1; seq <= 4; seq++) {
      await db.query(
        "INSERT INTO forgia_implementation_checkpoint(id, implementation_id, job_id, seq, cycle, phase, status, summary, payload) VALUES($1,$2,$3,$4,0,'supervisor','completed',$5,'{}'::jsonb)",
        [randomUUID(), sol6Impl, sol6Job, seq, `cp-${seq}`],
      );
    }
    const page1 = await getImplementationDetail(
      adminId,
      projectId,
      sol6Impl,
      orgId,
      { limit: 2 },
    );
    assert.equal(page1.messagesTotal, 5);
    assert.equal(page1.messagesHasMore, true);
    assert.deepEqual(
      page1.messages.map((m) => m.seq),
      [4, 5],
    );
    assert.equal(page1.checkpointsTotal, 4);
    assert.equal(page1.checkpointsHasMore, true);
    assert.deepEqual(
      page1.checkpoints.map((c) => c.seq),
      [3, 4],
    );
    const page2 = await getImplementationDetail(
      adminId,
      projectId,
      sol6Impl,
      orgId,
      { limit: 2, beforeMessageSeq: 4 },
    );
    assert.equal(page2.messagesHasMore, true);
    assert.deepEqual(
      page2.messages.map((m) => m.seq),
      [2, 3],
    );
    const page3 = await getImplementationDetail(
      adminId,
      projectId,
      sol6Impl,
      orgId,
      { limit: 2, beforeMessageSeq: 2 },
    );
    assert.equal(page3.messagesHasMore, false);
    assert.deepEqual(
      page3.messages.map((m) => m.seq),
      [1],
    );

    // 3. Regression (Luna #3 + Mai Code #1): recoverExpiredLeases syncs BOTH job and org implementation state.
    const leaseExpired = new Date(Date.now() - 60_000);
    const reqImpl = await insertImpl(projectId, { state: "running" });
    const reqJob = await insertJob(projectId, reqImpl, {
      state: "running",
      attempts: 1,
      maxAttempts: 3,
      leaseToken: randomUUID(),
      leaseExpiresAt: leaseExpired,
    });
    const failImpl = await insertImpl(projectId, { state: "running" });
    const failJob = await insertJob(projectId, failImpl, {
      state: "running",
      attempts: 3,
      maxAttempts: 3,
      leaseToken: randomUUID(),
      leaseExpiresAt: leaseExpired,
    });
    const cancImpl = await insertImpl(projectId, { state: "running" });
    const cancJob = await insertJob(projectId, cancImpl, {
      state: "running",
      attempts: 1,
      maxAttempts: 3,
      cancelRequested: true,
      leaseToken: randomUUID(),
      leaseExpiresAt: leaseExpired,
    });
    await recoverExpiredLeases();
    assert.equal(
      (
        await db.query<{ state: string }>(
          "SELECT state FROM public.forgia_implementation_job WHERE id=$1",
          [reqJob],
        )
      ).rows[0]?.state,
      "queued",
    );
    assert.equal(
      (
        await db.query<{ state: string }>(
          "SELECT state FROM forgia_implementation WHERE id=$1",
          [reqImpl],
        )
      ).rows[0]?.state,
      "queued",
    );
    assert.equal(
      (
        await db.query<{ state: string }>(
          "SELECT state FROM public.forgia_implementation_job WHERE id=$1",
          [failJob],
        )
      ).rows[0]?.state,
      "failed",
    );
    assert.equal(
      (
        await db.query<{ state: string }>(
          "SELECT state FROM forgia_implementation WHERE id=$1",
          [failImpl],
        )
      ).rows[0]?.state,
      "failed",
    );
    assert.equal(
      (
        await db.query<{ state: string }>(
          "SELECT state FROM public.forgia_implementation_job WHERE id=$1",
          [cancJob],
        )
      ).rows[0]?.state,
      "cancelled",
    );
    assert.equal(
      (
        await db.query<{ state: string }>(
          "SELECT state FROM forgia_implementation WHERE id=$1",
          [cancImpl],
        )
      ).rows[0]?.state,
      "cancelled",
    );
    await db.query(
      "UPDATE public.forgia_implementation_job SET state='completed' WHERE id=$1",
      [reqJob],
    );

    // 4. Regression (Mai Code #3): recoverStaleImplementations updates pushing repo push_state and orphaned queued rows.
    const staleTime = new Date(Date.now() - 20 * 60_000).toISOString();
    // Last receipt committed but the process died before settling the batch.
    const published = await insertImpl(projectId, {
      state: "pushing",
      phase: "push",
      updatedAt: staleTime,
    });
    const receipt = await insertRepoRow(published, repoId, {
      pushState: "pushed",
    });
    await db.query(
      "UPDATE forgia_implementation_repo SET pushed_commit=$2,pushed_at=now(),pushed_branch=(SELECT branch_name FROM forgia_implementation WHERE id=$3) WHERE id=$1",
      [receipt, BASE_SHA, published],
    );
    await db.query(
      "UPDATE forgia_implementation SET artifact_retention_pushed_days=1 WHERE id=$1",
      [published],
    );
    const staleUncImpl = await insertImpl(projectId, {
      state: "pushing",
      phase: "push",
      pendingPush: {
        repositoryId: repoId,
        branchName: "forgia/stale",
        commitSha: BASE_SHA,
        startedAt: staleTime,
      },
      updatedAt: staleTime,
    });
    const staleUncRepo = await insertRepoRow(staleUncImpl, repoId, {
      pushState: "pushing",
    });
    const staleNoPendImpl = await insertImpl(projectId, {
      state: "pushing",
      phase: "push",
      updatedAt: staleTime,
    });
    const staleNoPendRepo = await insertRepoRow(staleNoPendImpl, repoId, {
      pushState: "pushing",
    });
    const orphanQueuedImpl = await insertImpl(projectId, {
      state: "queued",
      updatedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    });
    // The same implementation ID is active only in the second organization.
    // Its idle tenant pool must stay closed even with a dated queue entry.
    await otherDb.query(
      "UPDATE forgia_implementation SET id=$2, state='queued', updated_at=$3 WHERE id=$1",
      [otherImpl, orphanQueuedImpl, staleTime],
    );
    const activeElsewhere = await insertJob(projectId, orphanQueuedImpl, {
      organizationId: otherOrg,
    });
    await evictIdleOrganizationPools(-1);
    const idleTenant = getOrganizationDatabase(otherOrg, otherSchema);
    const connections = async () =>
      (
        await db.query(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND application_name=$1",
          ["forgia:" + otherOrg],
        )
      ).rows[0].n;
    assert.equal(await connections(), 0);
    await recoverStaleImplementations(true);
    assert.equal(
      await connections(),
      0,
      "idle sweep opened a tenant connection",
    );
    const otherState = async () =>
      (
        await idleTenant.query(
          "SELECT state FROM forgia_implementation WHERE id=$1",
          [orphanQueuedImpl],
        )
      ).rows[0].state;
    assert.equal(await otherState(), "queued");
    assert.equal(
      (
        await db.query<{ state: string }>(
          "SELECT state FROM forgia_implementation WHERE id=$1",
          [orphanQueuedImpl],
        )
      ).rows[0]?.state,
      "paused",
    );

    await db.query(
      "UPDATE public.forgia_implementation_job SET state='cancelled' WHERE id=$1",
      [activeElsewhere],
    );
    await recoverStaleImplementations(true);
    assert.equal(await otherState(), "paused");
    assert.deepEqual(
      (
        await db.query(
          `SELECT state,current_phase,revision,workspace_status,artifacts_expire_at>now() AS retained,
        (SELECT clean_workspace FROM forgia_implementation_cleanup WHERE implementation_id=i.id) AS cleanup,
        (SELECT count(*)::int FROM forgia_audit WHERE action='project.implementation.push.completed' AND details->>'implementationId'=i.id::text) AS audits
       FROM forgia_implementation i WHERE id=$1`,
          [published],
        )
      ).rows,
      [
        {
          state: "pushed",
          current_phase: "done",
          revision: 1,
          workspace_status: "pending_cleanup",
          retained: true,
          cleanup: true,
          audits: 1,
        },
      ],
    );
    assert.equal(
      (await db.query("SHOW search_path")).rows[0].search_path,
      "organization_default",
    );
    assert.equal(
      (
        await db.query<{ state: string }>(
          "SELECT state FROM forgia_implementation WHERE id=$1",
          [staleUncImpl],
        )
      ).rows[0]?.state,
      "uncertain",
    );
    assert.equal(
      (
        await db.query<{ push_state: string }>(
          "SELECT push_state FROM forgia_implementation_repo WHERE id=$1",
          [staleUncRepo],
        )
      ).rows[0]?.push_state,
      "uncertain",
    );
    assert.equal(
      (
        await db.query<{ state: string }>(
          "SELECT state FROM forgia_implementation WHERE id=$1",
          [staleNoPendImpl],
        )
      ).rows[0]?.state,
      "ready_for_review",
    );
    assert.equal(
      (
        await db.query<{ push_state: string }>(
          "SELECT push_state FROM forgia_implementation_repo WHERE id=$1",
          [staleNoPendRepo],
        )
      ).rows[0]?.push_state,
      "failed",
    );
    // A tenant whose schema is not yet available must not block recovery
    // of another tenant in the same batch.
    const unavailable = randomUUID();
    await db.query(
      "INSERT INTO public.forgia_organization(id,schema_name) VALUES($1,$2)",
      [unavailable, "organization_" + unavailable.replaceAll("-", "")],
    );
    try {
      await idleTenant.query(
        "UPDATE forgia_implementation SET state='pushing', updated_at=$2 WHERE id=$1",
        [orphanQueuedImpl, staleTime],
      );
      await recoverStaleImplementations(true);
      assert.equal(await otherState(), "ready_for_review");
    } finally {
      await db.query("DELETE FROM public.forgia_organization WHERE id=$1", [
        unavailable,
      ]);
    }

    // 5. Regression (Luna Finding #2 + Bug #15): cancel state guards prevent overwriting cancelled rows.
    const raceImpl = await insertImpl(projectId, { state: "cancelled" });
    assert.equal(
      (
        await db.query(
          "UPDATE forgia_implementation SET state='running' WHERE id=$1 AND state='queued'",
          [raceImpl],
        )
      ).rowCount,
      0,
    );
    assert.equal(
      (
        await db.query(
          "UPDATE forgia_implementation SET state='paused' WHERE id=$1 AND state='running'",
          [raceImpl],
        )
      ).rowCount,
      0,
    );
    assert.equal(
      (
        await db.query<{ state: string }>(
          "SELECT state FROM forgia_implementation WHERE id=$1",
          [raceImpl],
        )
      ).rows[0]?.state,
      "cancelled",
    );

    // 6. Regression (Luna Finding #3 + Luna #5): immediate resume while old running job exists returns 409 & rolls back cleanly.
    const resumeRaceImpl = await insertImpl(projectId, { state: "cancelled" });
    await insertRepoRow(resumeRaceImpl, repoId);
    const activeOldJob = await insertJob(projectId, resumeRaceImpl, {
      state: "running",
      cancelRequested: true,
      leaseToken: randomUUID(),
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });
    await assert.rejects(
      () =>
        resumeImplementation(adminId, projectId, resumeRaceImpl, {
          action: "resume",
          revision: 0,
        }),
      (err: unknown) =>
        Boolean(
          err &&
          typeof err === "object" &&
          "statusCode" in err &&
          (err as { statusCode: number }).statusCode === 409,
        ),
    );
    assert.equal(
      (
        await db.query<{ state: string }>(
          "SELECT state FROM forgia_implementation WHERE id=$1",
          [resumeRaceImpl],
        )
      ).rows[0]?.state,
      "cancelled",
    );
    await db.query(
      "UPDATE public.forgia_implementation_job SET state='cancelled', lease_token=NULL, lease_expires_at=NULL WHERE id=$1",
      [activeOldJob],
    );

    // 7. Regression (Luna #2): pre-pending_push failure reverts implementation to ready_for_review (not stuck in pushing).
    const pushFailImpl = await insertImpl(projectId, {
      state: "ready_for_review",
      phase: "awaiting_user",
    });
    const pushFailRepo = await insertRepoRow(pushFailImpl, repoId, {
      pushState: "pending",
    });
    await assert.rejects(
      pushImplementation(adminId, projectId, pushFailImpl, {
        action: "push",
        revision: 0,
        confirmed: true,
      }),
      { statusCode: 409 },
    );
    const client = await db.connect();
    try {
      const policy = await captureExclusionPolicy(client, projectId, [repoId]);
      await client.query(
        "UPDATE forgia_implementation SET ai_exclusion_policy=$2 WHERE id=$1",
        [pushFailImpl, JSON.stringify(policy)],
      );
    } finally {
      client.release();
    }
    await assert.rejects(
      pushImplementation(adminId, projectId, pushFailImpl, {
        action: "push",
        revision: 0,
        confirmed: true,
        branchName,
      }),
      { statusCode: 409 },
    );
    const pushFailResult = await pushImplementation(
      adminId,
      projectId,
      pushFailImpl,
      { action: "push", revision: 0, confirmed: true },
    );
    assert.equal(pushFailResult.state, "ready_for_review");
    assert.equal(pushFailResult.lastErrorCode, "workspace-missing");
    assert.equal(
      (
        await db.query<{ push_state: string }>(
          "SELECT push_state FROM forgia_implementation_repo WHERE id=$1",
          [pushFailRepo],
        )
      ).rows[0]?.push_state,
      "failed",
    );

    // 8. Regression (Bug #7): captureDiffSnapshots deletes stale encrypted diff artifact when diff becomes empty.
    const diffImpl = await insertImpl(projectId, { state: "running" });
    const { diffRepoRow, diffWs } = await prepareWorktree(
      projectId,
      repoId,
      diffImpl,
    );
    await writeFile(join(diffWs, "a.txt"), "changed\n");
    const repoSnapshot = (
      await db.query<StoredImplementationRepoRow>(
        "SELECT * FROM forgia_implementation_repo WHERE id=$1",
        [diffRepoRow],
      )
    ).rows[0]!;
    const leaseToken = randomUUID();
    const policy = {
      version: 1 as const,
      capturedAt: null,
      repositories: [{ id: repoId, rules: ["private.env"] }],
    };
    const diffJob = {
      id: await insertJob(projectId, diffImpl, {
        state: "running",
        leaseToken,
        leaseExpiresAt: new Date(Date.now() + 60_000),
      }),
      organization_id: orgId,
      project_id: projectId,
      implementation_id: diffImpl,
      owner_id: adminId,
      kind: "initial" as const,
      lease_token: leaseToken,
      deadline_at: new Date(Date.now() + 60_000),
      attempts: 1,
      max_attempts: 3,
      resume_from_seq: 0,
      schema_name: "organization_default",
    };
    await captureDiffSnapshots(db, diffJob, [repoSnapshot], policy);
    assert.equal(
      (
        await db.query<{ has_diff_artifact: boolean }>(
          "SELECT has_diff_artifact FROM forgia_implementation_repo WHERE id=$1",
          [diffRepoRow],
        )
      ).rows[0]?.has_diff_artifact,
      true,
    );
    assert.match(
      await readEncryptedDiffArtifact(
        orgId,
        diffImpl,
        diffRepoRow,
        repoSnapshot.diff_artifact_id,
      ),
      /changed/,
    );
    const previousArtifact = repoSnapshot.diff_artifact_id;
    assert.ok(previousArtifact);
    // A delayed snapshot may still have the same valid lease, but it no
    // longer owns the generation or artifact from which it was prepared.
    for (const stale of [
      { workspace_generation: randomUUID() },
      { diff_artifact_id: randomUUID() },
      { workspace_resource: randomUUID() },
    ]) {
      await assert.rejects(
        captureDiffSnapshots(
          db,
          diffJob,
          [{ ...repoSnapshot }],
          policy,
          undefined,
          [{ ...repoSnapshot, ...stale }],
        ),
        /review-repository-unavailable/,
      );
    }
    await writeFile(join(diffWs, "a.txt"), "uncommitted artifact\n");
    await assert.rejects(
      captureDiffSnapshots(db, diffJob, [repoSnapshot], policy, async () => {
        throw Error("failed checkpoint");
      }),
      /failed checkpoint/,
    );
    const stillCurrent = await db.query(
      "SELECT diff_artifact_id FROM forgia_implementation_repo WHERE id=$1",
      [diffRepoRow],
    );
    assert.equal(stillCurrent.rows[0].diff_artifact_id, previousArtifact);
    assert.match(
      await readEncryptedDiffArtifact(
        orgId,
        diffImpl,
        diffRepoRow,
        previousArtifact,
      ),
      /changed/,
    );
    await writeFile(join(diffWs, "a.txt"), "base\n");
    await captureDiffSnapshots(db, diffJob, [repoSnapshot], policy);
    assert.equal(
      (
        await db.query<{ has_diff_artifact: boolean }>(
          "SELECT has_diff_artifact FROM forgia_implementation_repo WHERE id=$1",
          [diffRepoRow],
        )
      ).rows[0]?.has_diff_artifact,
      false,
    );
    await assert.rejects(() =>
      readEncryptedDiffArtifact(orgId, diffImpl, diffRepoRow, previousArtifact),
    );

    await writeFile(join(diffWs, "private.env"), "fixture-private");
    const summary = await captureDiffSnapshots(
      db,
      diffJob,
      [repoSnapshot],
      policy,
    );
    assert.doesNotMatch(summary, /fixture-private/);
    const invalid = await db.query(
      "SELECT diff_stats,has_diff_artifact FROM forgia_implementation_repo WHERE id=$1",
      [diffRepoRow],
    );
    assert.deepEqual(invalid.rows[0], {
      diff_stats: null,
      has_diff_artifact: false,
    });
    await db.query(
      "UPDATE public.forgia_implementation_job SET state='completed' WHERE id=$1",
      [diffJob.id],
    );
    await assert.rejects(
      captureDiffSnapshots(db, diffJob, [repoSnapshot], policy),
      /lease-lost/,
    );

    // 9. Regression (Mai Code #4 + retention 0): cleanup preserves unpublished workspaces and removes expired pushed ones.
    const pausedKeepImpl = await insertImpl(projectId, {
      state: "paused",
      workspaceExpireAt: new Date(Date.now() - 86400_000),
    });
    const pausedKeepWs = implementationWorkspacePath(
      orgId,
      projectId,
      pausedKeepImpl,
      repoId,
    );
    const pausedArtRepo = randomUUID();
    await mkdir(pausedKeepWs, { recursive: true });
    await writeFile(join(pausedKeepWs, "keep.txt"), "keep");
    await writeEncryptedDiffArtifact(
      orgId,
      pausedKeepImpl,
      pausedArtRepo,
      "keep-diff",
    );
    await db.query(
      "INSERT INTO forgia_implementation_cleanup(implementation_id, project_id, clean_workspace, clean_session, clean_artifacts, requested_at, next_attempt_at) VALUES($1,$2,true,true,true,now(),now())",
      [pausedKeepImpl, projectId],
    );
    const pushedCleanImpl = await insertImpl(projectId, {
      state: "pushed",
      phase: "done",
      workspaceExpireAt: new Date(Date.now() - 86400_000),
    });
    const pushedCleanWs = implementationWorkspacePath(
      orgId,
      projectId,
      pushedCleanImpl,
      repoId,
    );
    const pushedCleanGit = join(
      filesDir,
      "impl-git",
      orgId,
      projectId,
      pushedCleanImpl,
      repoId,
    );
    await mkdir(pushedCleanWs, { recursive: true });
    await mkdir(pushedCleanGit, { recursive: true, mode: 0o700 });
    await cleanupImplementations();
    await access(join(pausedKeepWs, "keep.txt"));
    assert.equal(
      await readEncryptedDiffArtifact(orgId, pausedKeepImpl, pausedArtRepo),
      "keep-diff",
    );
    assert.equal(
      (
        await db.query(
          "SELECT 1 FROM forgia_implementation_cleanup WHERE implementation_id=$1",
          [pausedKeepImpl],
        )
      ).rowCount,
      0,
    );
    assert.equal(
      (
        await db.query<{ workspace_status: string }>(
          "SELECT workspace_status FROM forgia_implementation WHERE id=$1",
          [pushedCleanImpl],
        )
      ).rows[0]?.workspace_status,
      "cleaned",
    );
    await assert.rejects(() => access(pushedCleanWs));
    await assert.rejects(() => access(pushedCleanGit));

    // 10. Regression (Bug #12): deleteImplementation removes row and cleans up workspace/git/artifacts.
    const delImpl = await insertImpl(projectId, { state: "paused" });
    const delWs = implementationWorkspacePath(
      orgId,
      projectId,
      delImpl,
      repoId,
    );
    const delGit = join(
      filesDir,
      "impl-git",
      orgId,
      projectId,
      delImpl,
      repoId,
    );
    await mkdir(delWs, { recursive: true });
    await mkdir(delGit, { recursive: true, mode: 0o700 });
    await writeEncryptedDiffArtifact(orgId, delImpl, randomUUID(), "bye");
    await deleteImplementation(adminId, projectId, delImpl, 0);
    assert.equal(
      (
        await db.query("SELECT 1 FROM forgia_implementation WHERE id=$1", [
          delImpl,
        ])
      ).rowCount,
      0,
    );
    await cleanupImplementations();
    await assert.rejects(() => access(delWs));
    await assert.rejects(() => access(delGit));
    await verifyListPages(clientId);
  } finally {
    await db.query(
      "DELETE FROM public.forgia_implementation_job WHERE organization_id=$1 AND project_id=$2",
      [orgId, projectId],
    );
    await db.query("DELETE FROM forgia_project WHERE client_id=$1", [clientId]);
    await db.query("DELETE FROM forgia_client WHERE id=$1", [clientId]);
    await closeDatabases();
  }
}

if (process.argv[2] === "--cleanup") {
  try {
    await cleanupImplementations();
  } finally {
    await closeDatabases();
  }
} else if (process.argv[2] === "--execute") {
  try {
    const job = await claimNextFairJob();
    assert.ok(job);
    await executeClaimedJob(job);
  } finally {
    await closeDatabases();
  }
} else if (process.argv[2] === "--resume") {
  try {
    await resumeImplementation(adminId, process.argv[3]!, process.argv[4]!, {
      action: "resume",
      revision: 0,
    });
    process.stdout.write("accepted");
  } catch (error) {
    if (!(
      error instanceof Error &&
      "statusCode" in error &&
      error.statusCode === 429
    ))
      throw error;
    process.stdout.write("limited");
  } finally {
    await closeDatabases();
  }
} else if (process.argv[2] === "--measure") {
  try {
    await measureClaims(db, process.argv.slice(3));
  } finally {
    await closeDatabases();
  }
} else if (process.argv[2] === "--claim") {
  try {
    const claim = await claimNextFairJob();
    if (claim) process.stdout.write(claim.id);
  } finally {
    await closeDatabases();
  }
} else {
  await initializeQueueFixture();
  await assertRecoveryIndex(db);
  await verifyExecutionUpgrade();
  await verifyDatabaseDisconnects();
  await main();
}
