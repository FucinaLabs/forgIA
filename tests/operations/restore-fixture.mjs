import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { randomUUID as uuid } from "node:crypto";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import {
  getRootDatabase,
  configureConnectionResolver,
  getOrganizationDatabase,
  closeDatabases,
  transaction,
} from "../../server/lib/database.ts";
import { reencryptRotatedRecords } from "../../server/domains/organizations/reencrypt.ts";
import { upgradeDatabase } from "../../server/lib/upgrade.ts";
import { getContext } from "unctx";
import {
  configureOrganizationMigrations,
  initializeOrganization,
} from "../../server/domains/organizations/schema.ts";
import {
  writeEncryptedDiffArtifact,
  readEncryptedDiffArtifact,
} from "../../server/domains/implementations/artifact-storage.ts";
import {
  writeEncryptedAttachmentFile,
  readEncryptedAttachmentFile,
} from "../../server/domains/interviews/attachment-storage.ts";
import {
  readDecryptedSessionFile,
  writeEncryptedSessionFile,
} from "../../runtime/session-files.ts";
import {
  parseEnvelopeHeader,
  encryptValue,
  decryptValue,
  repositoryIdentity,
} from "../../server/lib/encryption.ts";
import {
  implementationWorkspacePath,
  readWorkspaceDiff,
  verifiedWorkspaceTree,
} from "../../server/domains/repositories/git-workspace.ts";
import {
  recoverStaleImplementations,
  claimNextFairJob,
  recoverExpiredLeases,
} from "../../server/domains/implementations/scheduler.ts";

function repositoryGit(dir, gitdir) {
  return (...args) =>
    execFileSync("git", ["--git-dir", gitdir, "--work-tree", dir, ...args], {
      cwd: dir,
      encoding: "utf8",
    }).trim();
}

export async function restoreFixture(mode, databaseName) {
  assert.ok(["source", "wrong", "restore", "rotate", "retired"].includes(mode));
  const url = new URL(process.env.DR_FIXTURE_DATABASE);
  assert.equal(url.hostname, "127.0.0.1");
  assert.ok(url.port);
  assert.equal(url.pathname, "/" + databaseName);
  assert.equal(url.username, "forgia");
  assert.match(url.password, /^[a-f0-9]{64}$/);
  process.env.DATABASE_URL = url.href;
  const root = process.env.DR_VOLUME;
  assert.equal(root, join(tmpdir(), mode === "source" ? "source" : "restored"));
  const files = join(root, "files");
  assert.equal(process.env.FORGIA_FILES_DIR, files);
  assert.equal(
    process.env.FORGIA_IMPL_WORKSPACES_DIR,
    join(root, "workspaces"),
  );
  const org = "00000000-0000-4000-8000-000000000001",
    owner = "restore-fixture-admin";
  const secret = process.env.SESSION_KEY;
  configureConnectionResolver((url) => url);
  getContext("nitro-app").set({
    event: {
      context: {
        organization: { id: org, schema_name: "organization_default" },
      },
    },
  });
  const db = getOrganizationDatabase(org, "organization_default");
  const migrations = "./server/database/migrations";
  const scripts = await Promise.all(
    (await readdir(migrations))
      .filter((f) => f.endsWith(".sql"))
      .sort()
      .map(async (name) => ({
        name,
        sql: await readFile(join(migrations, name), "utf8"),
      })),
  );
  configureOrganizationMigrations(scripts);
  const remote = "https://restore.invalid/git";
  const session = (id, implementation = false) =>
    join(
      root,
      implementation ? "impl-sessions" : "pi-sessions",
      id,
      implementation ? "coder-epoch-1.jsonl" : "epoch-1.jsonl",
    );
  const payload = Buffer.from("restore-attachment");
  const text = Buffer.from("synthetic-session-only");
  const data = {
    db,
    scripts,
    owner,
    org,
    remote,
    files,
    session,
    payload,
    secret,
    text,
  };
  try {
    if (mode === "source") {
      await seed(data);
      return;
    }
    assert.equal(
      (await db.query("SELECT count(*)::int AS n FROM forgia_migration"))
        .rows[0].n,
      configureOrganizationMigrations(scripts).business.length,
    );
    const row = (
      await db.query(`SELECT l.*,i.project_id,i.pending_push,c.payload,r.url_encrypted,j.state AS job FROM forgia_implementation i
   JOIN forgia_implementation_repo l ON i.id=l.implementation_id JOIN forgia_implementation_checkpoint c ON c.implementation_id=i.id
   JOIN public.forgia_implementation_job j ON c.job_id=j.id JOIN forgia_repository r ON r.id=l.repository_id`)
    ).rows[0];
    const attachment = (
      await db.query(
        "SELECT * FROM forgia_interview_attachment WHERE stored_on_disk",
      )
    ).rows[0];
    if (mode === "rotate" || mode === "retired") {
      await verifyKeyRollover({ ...data, row, attachment }, mode === "rotate");
      return;
    }
    if (mode === "wrong") {
      await assert.rejects(
        readEncryptedAttachmentFile(
          org,
          attachment.interview_id,
          attachment.id,
        ),
      );
      await assert.rejects(
        readDecryptedSessionFile(
          session(attachment.interview_id),
          secret,
          attachment.interview_id,
          1,
        ),
      );
      await assert.rejects(
        readEncryptedDiffArtifact(
          org,
          row.implementation_id,
          row.id,
          row.diff_artifact_id,
        ),
      );
      assert.throws(() =>
        decryptValue(
          row.url_encrypted,
          "git-url",
          org + ":" + row.repository_id,
        ),
      );
      await assert.rejects(
        readDecryptedSessionFile(
          session(row.implementation_id, true),
          secret,
          row.implementation_id,
          1,
        ),
      );
      console.log(
        "Wrong keys rejected for both sessions, Git URL, attachment and diff.",
      );
      return;
    }
    await verifyRestored({ ...data, row, attachment });
  } finally {
    await closeDatabases();
  }
}

async function seed({
  db,
  scripts,
  owner,
  org,
  remote,
  files,
  session,
  payload,
  secret,
  text,
}) {
  await upgradeDatabase(getRootDatabase(), scripts);
  await db.query(
    'INSERT INTO public."user"(id,name,email,"isAdmin","twoFactorEnabled") VALUES($1,$2,$3,true,true)',
    [owner, "Fixture", "dr@fixture.invalid"],
  );
  await db.query(
    "INSERT INTO public.forgia_organization_member(organization_id,person_id,is_admin) VALUES($1,$2,true) ON CONFLICT DO NOTHING",
    [org, owner],
  );
  const [
    client,
    project,
    impl,
    repo,
    link,
    artifact,
    gen,
    job,
    interview,
    att,
    tenant,
  ] = Array.from({ length: 11 }, () => uuid());
  await transaction(async (c) => {
    await c.query(
      "INSERT INTO public.forgia_organization(id,schema_name) VALUES($1,'organization_restore')",
      [tenant],
    );
    await initializeOrganization(
      c,
      tenant,
      "organization_restore",
      "Restore fixture",
    );
  }, db);
  await db.query(
    "INSERT INTO organization_restore.forgia_client(id,name) VALUES($1,'Other tenant')",
    [client],
  );
  await db.query(
    "INSERT INTO forgia_client(id,name) VALUES($1,'Main tenant')",
    [client],
  );
  await db.query(
    "INSERT INTO forgia_project(id,client_id,name,description) VALUES($1,$2,'Restore','')",
    [project, client],
  );
  await db.query(
    "INSERT INTO public.forgia_repository_key(id, organization_id, identity_hash) VALUES($1,$2,$3)",
    [repo, org, repositoryIdentity(remote)],
  );
  await db.query(
    "INSERT INTO forgia_repository(id,project_id,name,url_encrypted,visibility,username,token_encrypted,reference_branch,revision) VALUES($1,$2,'Fixture',$3,'public','',NULL,'main',0)",
    [repo, project, encryptValue(remote, "git-url", org + ":" + repo)],
  );
  const dir = implementationWorkspacePath(org, project, impl, repo, gen);
  const gitdir = join(files, "impl-git", org, project, impl, repo);
  await mkdir(dir, { recursive: true });
  await mkdir(gitdir, { recursive: true });
  const git = repositoryGit(dir, gitdir);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "dr@fixture.invalid");
  await writeFile(join(dir, "fixture.txt"), "base\n");
  git("add", "fixture.txt");
  git("commit", "-qm", "fixture");
  const base = git("rev-parse", "HEAD");
  await writeFile(join(dir, "fixture.txt"), "changed\n");
  const { diffText, stats } = await readWorkspaceDiff(dir, base, []);
  await writeEncryptedDiffArtifact(org, impl, link, diffText, artifact);
  const sha = git("commit-tree", stats.reviewTree, "-p", base, "-m", "fixture");
  const pending = {
    repositoryId: repo,
    branchName: "forgia/fixture",
    commitSha: sha,
    startedAt: new Date().toISOString(),
  };
  const add = async (id, state, phase, push) =>
    db.query(
      `INSERT INTO forgia_implementation(id,project_id,owner_id,connection_revision,system_revision,external_ticket_id,ticket_snapshot,branch_name,state,current_phase,max_review_cycles,timeout_ms,default_provider,default_model,ai_exclusion_policy,pending_push,updated_at)
  VALUES($1,$2,$3,0,0,'F1','{}','forgia/fixture',$4,$5,2,120000,'openai','fixture','{}',$6,now()-interval '1 hour')`,
      [id, project, owner, state, phase, push],
    );
  await add(impl, "pushing", "push", pending);
  await add(uuid(), "pushed", "done", null);
  await add(uuid(), "uncertain", "push", pending);
  await db.query(
    "INSERT INTO forgia_implementation_repo(id,implementation_id,repository_id,repository_name,repository_revision,base_branch,base_commit,diff_stats,has_diff_artifact,diff_artifact_id,workspace_generation,push_state) VALUES($1,$2,$3,'Fixture',0,'main',$4,$5,true,$6,$7,'pushing')",
    [link, impl, repo, base, stats, artifact, gen],
  );
  await db.query(
    "INSERT INTO public.forgia_implementation_job(id,organization_id,project_id,implementation_id,owner_id,kind,state,deadline_at) VALUES($1,$2,$3,$4,$5,'initial','completed',now())",
    [job, org, project, impl, owner],
  );
  await db.query(
    "INSERT INTO forgia_implementation_checkpoint(id,implementation_id,job_id,seq,phase,status,payload) VALUES(gen_random_uuid(),$1,$2,1,'snapshot','completed',$3)",
    [impl, job, { commitSha: sha, tree: stats.reviewTree }],
  );
  await db.query(
    "INSERT INTO forgia_interview(id,project_id,owner_id,connection_revision,system_revision,mode,topic,provider,model,state,ai_exclusion_policy) VALUES($1,$2,$3,0,0,'new','restore','openai','fixture','uncertain','{}')",
    [interview, project, owner],
  );
  await db.query(
    "INSERT INTO forgia_interview_attachment(id,interview_id,kind,name,mime_type,size_bytes,stored_on_disk) VALUES($1,$2,'text','fixture.txt','text/plain',$3,true)",
    [att, interview, payload.length],
  );
  await writeEncryptedAttachmentFile(org, interview, att, payload);
  for (const [id, implementation] of [
    [interview, false],
    [impl, true],
  ]) {
    const path = session(id, implementation);
    await mkdir(dirname(path), { recursive: true });
    await writeEncryptedSessionFile(path, text, secret, id, 1);
  }
  await db.query(
    "SELECT nextval('public.forgia_implementation_step_identity')",
  );
  console.log("Restore fixture prepared with", scripts.length, "migrations.");
}

async function verifyRestored({
  db,
  scripts,
  org,
  remote,
  files,
  row,
  session,
  payload,
  secret,
  text,
  attachment,
}) {
  await upgradeDatabase(getRootDatabase(), scripts);
  assert.equal(
    (
      await db.query(
        "SELECT a.name || b.name AS both FROM forgia_client a JOIN organization_restore.forgia_client b USING(id)",
      )
    ).rows[0].both,
    "Main tenantOther tenant",
  );
  assert.equal(
    (
      await db.query(
        "SELECT nextval('public.forgia_implementation_step_identity')::int AS id",
      )
    ).rows[0].id,
    2001,
  );
  assert.equal(row.job, "completed");
  assert.equal(row.payload.commitSha, row.pending_push.commitSha);
  assert.equal(row.payload.tree, row.diff_stats.reviewTree);
  assert.equal(
    decryptValue(row.url_encrypted, "git-url", org + ":" + row.repository_id),
    remote,
  );
  assert.deepEqual(
    await readEncryptedAttachmentFile(
      org,
      attachment.interview_id,
      attachment.id,
    ),
    payload,
  );
  assert.deepEqual(
    await readDecryptedSessionFile(
      session(attachment.interview_id),
      secret,
      attachment.interview_id,
      1,
    ),
    text,
  );
  assert.deepEqual(
    await readDecryptedSessionFile(
      session(row.implementation_id, true),
      secret,
      row.implementation_id,
      1,
    ),
    text,
  );
  const diffText = await readEncryptedDiffArtifact(
    org,
    row.implementation_id,
    row.id,
    row.diff_artifact_id,
  );
  const dir = implementationWorkspacePath(
    org,
    row.project_id,
    row.implementation_id,
    row.repository_id,
    row.workspace_generation,
  );
  const check = (patch = diffText) =>
    verifiedWorkspaceTree(dir, {
      baseCommit: row.base_commit,
      stats: row.diff_stats,
      diffText: patch,
    });
  assert.equal(await check(), row.payload.tree);
  await assert.rejects(check(diffText + "mismatched backup"), /review-invalid/);
  const gitdir = join(
    files,
    "impl-git",
    org,
    row.project_id,
    row.implementation_id,
    row.repository_id,
  );
  const git = repositoryGit(dir, gitdir);
  git("fsck", "--full", "--no-dangling", row.payload.commitSha);
  assert.equal(
    git("rev-parse", row.payload.commitSha + "^{tree}"),
    row.payload.tree,
  );
  await writeFile(join(dir, "fixture.txt"), "mismatched backup\n");
  await assert.rejects(check, /review-invalid/);
  await writeFile(join(dir, "fixture.txt"), "changed\n");
  await check();
  const publications = async () =>
    (
      await db.query(
        "SELECT id,state,pending_push FROM forgia_implementation ORDER BY id",
      )
    ).rows;
  const expected = await publications();
  assert.deepEqual(expected.map((i) => i.state).sort(), [
    "pushed",
    "pushing",
    "uncertain",
  ]);
  const interrupted = expected.find((i) => i.id === row.implementation_id);
  assert.equal(interrupted.state, "pushing");
  assert.equal(interrupted.pending_push.commitSha, row.payload.commitSha);
  interrupted.state = "uncertain";
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw Error("unexpected network");
  };
  for (let i = 0; i < 2; i++) {
    await recoverExpiredLeases();
    await recoverStaleImplementations(true);
    assert.equal(await claimNextFairJob(), null);
    assert.deepEqual(await publications(), expected);
    assert.equal(
      (await db.query("SELECT state FROM forgia_interview")).rows[0].state,
      "uncertain",
    );
    assert.equal(
      (await db.query("SELECT push_state FROM forgia_implementation_repo"))
        .rows[0].push_state,
      "uncertain",
    );
  }
  assert.equal(calls, 0);
  console.log(
    "Restore drill passed for two tenants, sequence, job, checkpoint, encrypted payloads, Git tree and two recovery passes.",
  );
}

// Use distinct processes for rollover and removal of the old key. Existing
// files are rewritten explicitly. Database rotation runs via the real batch.
async function verifyKeyRollover(
  { db, org, remote, row, attachment, session, secret, payload, text },
  rewrite,
) {
  const company = {
    id: org,
    schema_name: "organization_default",
    database_key: "local",
  };
  const context = org + ":" + row.repository_id;
  assert.equal(decryptValue(row.url_encrypted, "git-url", context), remote);
  assert.equal(
    parseEnvelopeHeader(row.url_encrypted).keyId,
    rewrite ? "k1" : "k2",
  );
  if (rewrite) {
    await transaction(async (reader) => {
      await reader.query(
        "SELECT id FROM organization_default.forgia_repository WHERE id=$1 FOR UPDATE",
        [row.repository_id],
      );
      assert.equal(await reencryptRotatedRecords(company), 0);
      assert.deepEqual(
        (
          await reader.query(
            "SELECT url_encrypted FROM organization_default.forgia_repository WHERE id=$1",
            [row.repository_id],
          )
        ).rows[0].url_encrypted,
        row.url_encrypted,
      );
    }, getRootDatabase());
    assert.ok((await reencryptRotatedRecords(company)) > 0);
  }
  assert.equal(await reencryptRotatedRecords(company), 0);
  const updated = (
    await db.query("SELECT url_encrypted FROM forgia_repository WHERE id=$1", [
      row.repository_id,
    ])
  ).rows[0].url_encrypted;
  assert.equal(parseEnvelopeHeader(updated).keyId, "k2");
  assert.equal(decryptValue(updated, "git-url", context), remote);
  const link = [org, attachment.interview_id, attachment.id];
  const artifact = [org, row.implementation_id, row.id];
  const bytes = await readEncryptedAttachmentFile(...link);
  const diff = await readEncryptedDiffArtifact(
    ...artifact,
    row.diff_artifact_id,
  );
  assert.deepEqual(bytes, payload);
  assert.match(diff, /\+changed/);
  if (rewrite) {
    await writeEncryptedAttachmentFile(...link, bytes);
    await writeEncryptedDiffArtifact(...artifact, diff, row.diff_artifact_id);
  }
  for (const [id, impl] of [
    [attachment.interview_id, false],
    [row.implementation_id, true],
  ]) {
    const path = session(id, impl);
    const old = process.env.DR_PRIOR_SESSION_KEY;
    const options = { keyId: "k2", previousKeys: rewrite ? { k1: old } : {} };
    assert.deepEqual(
      await readDecryptedSessionFile(path, secret, id, 1, options),
      text,
    );
    if (rewrite) {
      await writeEncryptedSessionFile(path, text, secret, id, 1, "k2");
      await assert.rejects(readDecryptedSessionFile(path, old, id, 1));
    }
  }
  console.log(
    rewrite
      ? "Rotated database, attachment, diff and both sessions."
      : "Restored data verified without old keys.",
  );
}
