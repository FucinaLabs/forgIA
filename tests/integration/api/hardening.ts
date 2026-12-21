import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type pg from "pg";
import type { APIRequestContext } from "@playwright/test";

const execFileAsync = promisify(execFile);

const DEFAULT_ORG_ID = "00000000-0000-4000-8000-000000000001";

async function runKeyRotationAndStorageSubprocess(input: {
  databaseUrl: string;
  adminId: string;
  authSecret: string;
  bootstrapToken: string;
}) {
  const filesDir = await mkdtemp(join(tmpdir(), "forgia-hardening-files-"));
  const oldKey = "old-rotation-key-material-32-chars-minimum";
  const newKey = "new-rotation-key-material-32-chars-minimum";

  const script = `
    import assert from "node:assert/strict";
    import { createCipheriv, createHash, hkdfSync, randomBytes, randomUUID } from "node:crypto";
    import { access, mkdir, utimes, writeFile } from "node:fs/promises";
    import { join } from "node:path";
    import {getContext} from "unctx";
    import { configureConnectionResolver,closeDatabases, getOrganizationDatabase } from "./server/lib/database.ts";
    import { decryptValue } from "./server/lib/encryption.ts";
    import { decryptSmtp } from "./server/lib/smtp.ts";
    import { reencryptRotatedRecords } from "./server/domains/organizations/reencrypt.ts";
    import { cleanupExpiredInterviews } from "./server/domains/interviews/attachments.ts";
    import { writeEncryptedAttachmentFile } from "./server/domains/interviews/attachment-storage.ts";
    import { manageInterview } from "./server/domains/interviews/service.ts";

    const orgId = process.env.TEST_ORG_ID;
    const adminId = process.env.TEST_ADMIN_ID;
    const oldKey = process.env.TEST_OLD_KEY;
    const filesDir = process.env.FORGIA_FILES_DIR;
    getContext("nitro-app").set({event:{context:{organization:{id:orgId,schema_name:"organization_default"}}}});
    configureConnectionResolver(url=>url);
    const db=getOrganizationDatabase(orgId,"organization_default");

    function encryptK1Knowledge(text, projectId, knowledgeId) {
      const key = Buffer.from(hkdfSync("sha256", oldKey, "forgia-key-v2", "forgia:knowledge-content:k1", 32));
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(Buffer.from(\`knowledge-content:k1:\${orgId}:\${projectId}:\${knowledgeId}\`, "utf8"));
      const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
      return Buffer.concat([Buffer.from("FGK1", "ascii"), Buffer.from([2]), Buffer.from("k1", "utf8"), nonce, body, cipher.getAuthTag()]);
    }

    function encryptLegacySmtp(password) {
      const key = createHash("sha256").update("forgia:smtp:v1\\0").update(oldKey).digest();
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(Buffer.from(orgId));
      const body = Buffer.concat([cipher.update(password, "utf8"), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), body]);
    }

    async function countStaleKnowledge(projectId) {
      const rows = (await db.query(
        \`SELECT count(*)::int AS n FROM forgia_project_knowledge
         WHERE project_id=$1 AND (
           octet_length(content_encrypted) < 34
           OR substring(content_encrypted FROM 1 FOR 4) <> '\\\\x46474b31'::bytea
           OR substring(content_encrypted FROM 6 FOR get_byte(content_encrypted, 4)) <> convert_to('k2', 'UTF8')
         )\`,
        [projectId],
      )).rows[0];
      return rows.n;
    }

    const clientId = randomUUID();
    const projectId = randomUUID();
    const prevSmtp = (await db.query("SELECT enabled,host,port,secure,username,sender,password_encrypted,revision FROM forgia_smtp_settings WHERE id=1")).rows[0];
    const prevDiagnostics = (await db.query("SELECT id,details_encrypted FROM public.forgia_diagnostic")).rows;
    const prevRepos = (await db.query("SELECT id,url_encrypted,token_encrypted FROM forgia_repository")).rows;
    const prevOrgKnowledge = (await db.query("SELECT id,content_encrypted FROM forgia_organization_knowledge")).rows;
    try {
      await db.query("INSERT INTO forgia_client(id,name) VALUES($1,$2)", [clientId, "Hardening fixture client"]);
      await db.query("INSERT INTO forgia_project(id,client_id,name,description) VALUES($1,$2,$3,'')", [projectId, clientId, "Hardening fixture project"]);
      await db.query("INSERT INTO forgia_project_person(project_id,person_id,direct,is_project_admin) VALUES($1,$2,true,true)", [projectId, adminId]);

      // 1. reencryptRotatedRecords(): >60 k1 knowledge rows + legacy SMTP on organization_default (scope = orgId)
      const knowledgeRows = [];
      for (let i = 0; i < 65; i++) {
        const id = randomUUID();
        const text = \`Knowledge payload \${i}\`;
        knowledgeRows.push({ id, text });
        await db.query(
          "INSERT INTO forgia_project_knowledge(id,project_id,title,category,content,content_encrypted,byte_length,enabled) VALUES($1,$2,$3,'other',NULL,$4,$5,true)",
          [id, projectId, \`Entry \${String(i).padStart(3, "0")}\`, encryptK1Knowledge(text, projectId, id), Buffer.byteLength(text)],
        );
      }
      await db.query(
        "UPDATE forgia_smtp_settings SET enabled=true,host='smtp.example.test',port=587,secure=false,username='u',sender='s@example.test',password_encrypted=$1 WHERE id=1",
        [encryptLegacySmtp("legacy-smtp-secret")],
      );

      assert.equal(await countStaleKnowledge(projectId), 65);
      const firstPass = await reencryptRotatedRecords();
      assert.ok(firstPass >= 51, \`expected >=51 updates on pass 1, got \${firstPass}\`);
      const remainingAfterPass1 = await countStaleKnowledge(projectId);
      assert.ok(remainingAfterPass1 >= 15 && remainingAfterPass1 <= 65, \`expected 15..65 stale rows after pass 1, got \${remainingAfterPass1}\`);
      const smtpAfterPass1 = (await db.query("SELECT password_encrypted FROM forgia_smtp_settings WHERE id=1")).rows[0].password_encrypted;
      assert.equal(smtpAfterPass1.subarray(0, 4).toString("ascii"), "FGK1");
      assert.equal(smtpAfterPass1.subarray(5, 7).toString("utf8"), "k2");
      assert.equal(decryptSmtp(smtpAfterPass1, orgId), "legacy-smtp-secret");

      assert.throws(()=>decryptSmtp(smtpAfterPass1, ""));
      const secondPass = await reencryptRotatedRecords();
      assert.ok(secondPass >= remainingAfterPass1, \`expected >=\${remainingAfterPass1} updates on pass 2, got \${secondPass}\`);
      assert.equal(await countStaleKnowledge(projectId), 0);
      for (const sample of [knowledgeRows[0], knowledgeRows[50], knowledgeRows[64]]) {
        const enc = (await db.query("SELECT content_encrypted FROM forgia_project_knowledge WHERE id=$1", [sample.id])).rows[0].content_encrypted;
        assert.equal(decryptValue(enc, "knowledge-content", \`\${orgId}:\${projectId}:\${sample.id}\`), sample.text);
      }

      // 2. cleanupOrphanAttachmentDirs() + stale .tmp/.bak sweeper (>100 aged live dirs + 5 orphans)
      const orgInterviewsDir = join(filesDir, "interviews", orgId);
      const oldTime = new Date(Date.now() - 48 * 60 * 60 * 1000);
      const liveIds = [];
      for (let i = 0; i < 100; i++) {
        const id = randomUUID();
        liveIds.push(id);
        await db.query(
          "INSERT INTO forgia_interview(id,project_id,owner_id,connection_revision,system_revision,mode,topic,provider,model,state,ai_exclusion_policy) VALUES($1,$2,$3,0,0,'new','Live dir','openai','gpt-test','ready',$4::jsonb)",
          [id, projectId, adminId, JSON.stringify({ version: 1, capturedAt: null, repositories: [] })],
        );
        const dir = join(orgInterviewsDir, id);
        await mkdir(dir, { recursive: true });
        await utimes(dir, oldTime, oldTime);
      }
      const orphanIds = Array.from({ length: 5 }, () => randomUUID());
      for (const id of orphanIds) {
        const dir = join(orgInterviewsDir, id);
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, \`\${randomUUID()}.enc\`), "orphan");
        await utimes(dir, oldTime, oldTime);
      }
      const targetLiveDir = join(orgInterviewsDir, liveIds[0]);
      const staleTmp = join(targetLiveDir, \`.tmp-\${randomUUID()}\`);
      const staleBak = join(targetLiveDir, \`.bak-\${randomUUID()}\`);
      const freshTmp = join(targetLiveDir, \`.tmp-\${randomUUID()}\`);
      await writeFile(staleTmp, "stale");
      await writeFile(staleBak, "stale");
      await writeFile(freshTmp, "fresh");
      await utimes(staleTmp, oldTime, oldTime);
      await utimes(staleBak, oldTime, oldTime);
      const valid = randomUUID(), abandoned = randomUUID(), recent = randomUUID();
      const encrypted = id => join(targetLiveDir, id+".enc");
      for(const id of [valid,abandoned,recent]){
        await writeEncryptedAttachmentFile(orgId,liveIds[0],id,Buffer.from("data"));
        if(id!==recent) await utimes(encrypted(id),oldTime,oldTime);
      }
      await db.query("INSERT INTO forgia_interview_attachment(id,interview_id,kind,name,mime_type,size_bytes,stored_on_disk) VALUES($1,$2,'text','data.txt','text/plain',4,true)",[valid,liveIds[0]]);
      await utimes(targetLiveDir, oldTime, oldTime);

      await cleanupExpiredInterviews();

      for (const id of orphanIds) {
        await assert.rejects(() => access(join(orgInterviewsDir, id)));
      }
      await assert.rejects(() => access(staleTmp));
      await assert.rejects(() => access(staleBak));
      await access(freshTmp);
      await access(encrypted(valid));
      await access(encrypted(recent));
      await assert.rejects(access(encrypted(abandoned)),{code:"ENOENT"});
      for (const id of liveIds) {
        await access(join(orgInterviewsDir, id));
      }

      // 3. manageInterview("delete") removes the encrypted attachment directory on disk
      const deleteId = liveIds[1];
      const attachmentId = randomUUID();
      await writeEncryptedAttachmentFile(orgId, deleteId, attachmentId, Buffer.from("secret-attachment"));
      await access(join(orgInterviewsDir, deleteId, \`\${attachmentId}.enc\`));
      await manageInterview(adminId, projectId, deleteId, { action: "delete", revision: 0 });
      assert.equal((await db.query("SELECT 1 FROM forgia_interview WHERE id=$1", [deleteId])).rowCount, 0);
      await assert.rejects(() => access(join(orgInterviewsDir, deleteId)));
    } finally {
      await db.query("DELETE FROM forgia_project WHERE client_id=$1", [clientId]);
      await db.query("DELETE FROM forgia_client WHERE id=$1", [clientId]);
      for (const row of prevDiagnostics) {
        await db.query("UPDATE public.forgia_diagnostic SET details_encrypted=$2 WHERE id=$1", [row.id, row.details_encrypted]);
      }
      for (const row of prevRepos) {
        await db.query("UPDATE forgia_repository SET url_encrypted=$2,token_encrypted=$3 WHERE id=$1", [row.id, row.url_encrypted, row.token_encrypted]);
      }
      for (const row of prevOrgKnowledge) {
        await db.query("UPDATE forgia_organization_knowledge SET content_encrypted=$2 WHERE id=$1", [row.id, row.content_encrypted]);
      }
      await db.query(
        "UPDATE forgia_smtp_settings SET enabled=$1,host=$2,port=$3,secure=$4,username=$5,sender=$6,password_encrypted=$7,revision=$8 WHERE id=1",
        [prevSmtp.enabled, prevSmtp.host, prevSmtp.port, prevSmtp.secure, prevSmtp.username, prevSmtp.sender, prevSmtp.password_encrypted, prevSmtp.revision],
      );
      await closeDatabases();
    }
  `;

  try {
    const { stderr } = await execFileAsync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", script],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          DATABASE_URL: input.databaseUrl,
          BETTER_AUTH_SECRET: input.authSecret,
          FORGIA_BOOTSTRAP_TOKEN: input.bootstrapToken,
          FORGIA_FILES_DIR: filesDir,
          FORGIA_ENCRYPTION_KEY_ID: "k2",
          FORGIA_ENCRYPTION_KEY: newKey,
          FORGIA_ENCRYPTION_KEYS: JSON.stringify({ k1: oldKey }),
          TEST_ORG_ID: DEFAULT_ORG_ID,
          TEST_ADMIN_ID: input.adminId,
          TEST_OLD_KEY: oldKey,
        },
        timeout: 60000,
      },
    );
    assert.equal(stderr.includes("AssertionError"), false, stderr);
  } finally {
    await rm(filesDir, { recursive: true, force: true });
  }
}

export async function verifyHardening(input: {
  db: pg.Pool;
  admin: APIRequestContext;
  member: APIRequestContext;
  adminId: string;
  memberId: string;
  databaseUrl: string;
  authSecret: string;
  bootstrapToken: string;
}) {
  const { db, admin, member, adminId, memberId } = input;

  // 1. assignments.ts: org admin cannot modify assignments of a global installation admin (403).
  const companyResp = await admin.post("/api/companies", {
    data: { name: "Hardening Org Admin Scope", description: "" },
  });
  assert.equal(companyResp.status(), 201, await companyResp.text());
  const company = (await companyResp.json()) as { id: string };
  const headers = { "x-forgia-company": company.id };
  try {
    const promoteResp = await admin.post(
      `/api/companies/${company.id}/members`,
      {
        data: { email: "luca@example.test", isAdmin: true },
      },
    );
    assert.equal(promoteResp.status(), 200, await promoteResp.text());
    const rolesGet = await member.get(`/api/admin/people/${adminId}/roles`, {
      headers,
    });
    assert.equal(rolesGet.status(), 200, await rolesGet.text());
    const rolesData = (await rolesGet.json()) as {
      assignments: { version: string; installationAdmin: boolean };
    };
    assert.equal(rolesData.assignments.installationAdmin, true);
    const forbiddenPut = await member.put(
      `/api/admin/people/${adminId}/roles`,
      {
        headers,
        data: {
          version: rolesData.assignments.version,
          installationAdmin: true,
          companyAdmin: true,
          clientIds: [],
          projectAdminIds: [],
          projectParticipantIds: [],
        },
      },
    );
    assert.equal(forbiddenPut.status(), 403, await forbiddenPut.text());
  } finally {
    const schemaRow = (
      await db.query<{ schema_name: string }>(
        "SELECT schema_name FROM public.forgia_organization WHERE id=$1",
        [company.id],
      )
    ).rows[0];
    await db.query(
      "DELETE FROM public.forgia_impersonation_action WHERE organization_id=$1",
      [company.id],
    );
    await db.query(
      "DELETE FROM public.forgia_impersonation_preview WHERE organization_id=$1",
      [company.id],
    );
    await db.query(
      "DELETE FROM public.forgia_role_preview WHERE organization_id=$1",
      [company.id],
    );
    await db.query(
      "DELETE FROM public.forgia_organization_member WHERE organization_id=$1",
      [company.id],
    );
    await db.query(
      "UPDATE public.forgia_diagnostic SET organization_id=NULL WHERE organization_id=$1",
      [company.id],
    );
    await db.query("DELETE FROM public.forgia_organization WHERE id=$1", [
      company.id,
    ]);
    if (schemaRow && /^organization_[a-z0-9_]+$/.test(schemaRow.schema_name)) {
      await db.query(
        `DROP SCHEMA IF EXISTS "${schemaRow.schema_name}" CASCADE`,
      );
    }
  }

  // 2. 02-impersonation.ts: impersonated admin session blocked (403) on /api/invitations & /api/ticketing/systems.
  const startResp = await admin.post("/api/impersonation/start", {
    data: { targetId: memberId },
  });
  assert.equal(startResp.status(), 200, await startResp.text());
  try {
    const inviteBlocked = await admin.post("/api/invitations", {
      data: { email: "blocked-by-impersonation@example.test", role: "member" },
    });
    assert.equal(inviteBlocked.status(), 403, await inviteBlocked.text());
    const ticketingBlocked = await admin.post("/api/ticketing/systems", {
      data: {
        provider: "redmine",
        name: "Blocked",
        url: "https://tickets.example.test",
      },
    });
    assert.equal(ticketingBlocked.status(), 403, await ticketingBlocked.text());
  } finally {
    await admin.post("/api/impersonation/stop", { data: {} });
  }

  // 3. projects/commands.ts: project purge blocked (409) when an interview is in state='publishing'.
  const clientResp = await admin.post("/api/clients", {
    data: { name: "Hardening Purge Client", description: "" },
  });
  assert.equal(clientResp.status(), 201, await clientResp.text());
  const client = (await clientResp.json()) as { id: string };
  try {
    const projectResp = await admin.post("/api/projects", {
      data: {
        clientId: client.id,
        name: "Hardening Purge Project",
        description: "",
      },
    });
    assert.equal(projectResp.status(), 201, await projectResp.text());
    const project = (await projectResp.json()) as { id: string };
    const interviewId = randomUUID();
    await db.query(
      `INSERT INTO forgia_interview(id,project_id,owner_id,connection_revision,system_revision,mode,topic,provider,model,state,expires_at,ai_exclusion_policy)
       VALUES($1,$2,$3,0,0,'new','Publishing guard','openai','gpt-test','publishing',now()+interval '5 minutes',$4::jsonb)`,
      [
        interviewId,
        project.id,
        adminId,
        JSON.stringify({ version: 1, capturedAt: null, repositories: [] }),
      ],
    );
    const deleteResp = await admin.post(`/api/projects/${project.id}/delete`, {
      data: { revision: 0 },
    });
    assert.equal(deleteResp.status(), 200, await deleteResp.text());
    const purgeBlocked = await admin.post(`/api/projects/${project.id}/purge`, {
      data: { revision: 1 },
    });
    assert.equal(purgeBlocked.status(), 409, await purgeBlocked.text());
    await db.query("DELETE FROM forgia_interview WHERE id=$1", [interviewId]);
    const purgeOk = await admin.post(`/api/projects/${project.id}/purge`, {
      data: { revision: 1 },
    });
    assert.equal(purgeOk.status(), 200, await purgeOk.text());
  } finally {
    await db.query("DELETE FROM forgia_project WHERE client_id=$1", [
      client.id,
    ]);
    await db.query("DELETE FROM forgia_client WHERE id=$1", [client.id]);
  }

  // 4. Child process against real PostgreSQL + temp FORGIA_FILES_DIR.
  await runKeyRotationAndStorageSubprocess({
    databaseUrl: input.databaseUrl,
    adminId,
    authSecret: input.authSecret,
    bootstrapToken: input.bootstrapToken,
  });
}
