import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type pg from "pg";
import type { APIRequestContext, APIResponse } from "@playwright/test";
import { redmineBase } from "../../../server/domains/ticketing/providers/redmine";
import { encryptValue, decryptValue } from "../../../server/lib/encryption";
async function migrationPreservesKeys(db: pg.Pool, actor: string) {
  const client = await db.connect();
  const id = randomUUID(),
    second = randomUUID();
  const key = encryptValue(
    "fixture-legacy-key",
    "ticketing-key",
    `${id}:${actor}`,
  );
  try {
    await client.query("BEGIN");
    await client.query("CREATE SCHEMA ticketing_migration_fixture");
    await client.query("SET LOCAL search_path=ticketing_migration_fixture");
    await client.query(
      `CREATE TABLE forgia_global_capability(id text PRIMARY KEY);CREATE TABLE forgia_global_profile(id text PRIMARY KEY,name text);CREATE TABLE forgia_global_profile_capability(profile_id text,capability_id text);CREATE TABLE forgia_ticketing_connection(id uuid PRIMARY KEY,project_id uuid,provider text,name text,url text,external_project text,revision integer DEFAULT 0);CREATE TABLE forgia_ticketing_credential(connection_id uuid REFERENCES forgia_ticketing_connection(id) ON DELETE CASCADE,person_id text,key_encrypted bytea,PRIMARY KEY(connection_id,person_id));`,
    );
    await client.query(
      "INSERT INTO forgia_ticketing_connection(id,provider,name,url,external_project) VALUES($1,'redmine','Legacy','https://example.test/','fixture'),($2,'redmine','Legacy second','https://example.test/','other')",
      [id, second],
    );
    await client.query(
      "INSERT INTO forgia_ticketing_credential VALUES($1,$2,$3)",
      [id, actor, key],
    );
    await client.query(
      await readFile(
        "server/database/migrations/017_company_ticketing_systems.sql",
        "utf8",
      ),
    );
    const stored = (
      await client.query(
        "SELECT system_id,key_encrypted FROM forgia_ticketing_credential",
      )
    ).rows[0];
    assert.equal(stored.system_id, id);
    assert.ok(key.equals(stored.key_encrypted));
    assert.equal(
      decryptValue(stored.key_encrypted, "ticketing-key", `${id}:${actor}`),
      "fixture-legacy-key",
    );
    assert.equal(
      (await client.query("SELECT 1 FROM forgia_ticketing_system")).rowCount,
      2,
    );
    await client.query("DELETE FROM forgia_ticketing_connection WHERE id=$1", [
      id,
    ]);
    assert.equal(
      (await client.query("SELECT 1 FROM forgia_ticketing_credential"))
        .rowCount,
      1,
    );
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
}
export async function verifyTicketing(
  db: pg.Pool,
  admin: APIRequestContext,
  member: APIRequestContext,
  anonymous: APIRequestContext,
  stale: APIRequestContext,
  memberId: string,
) {
  const json = async (r: APIResponse, status = 200) => {
    assert.equal(r.status(), status, await r.text());
    return r.json();
  };
  await migrationPreservesKeys(db, memberId);
  assert.equal(
    redmineBase("https://example.test/redmine"),
    "https://example.test/redmine/",
  );
  for (const url of [
    "http://example.test",
    "https://user:secret@example.test",
    "https://example.test/?key=secret",
    "https://example.test/#secret",
  ])
    assert.throws(() => redmineBase(url));
  const systems = "/api/ticketing/systems";
  const input = {
    name: "Redmine fixture",
    provider: "redmine",
    url: "https://git-fixture:9443/redmine",
  };
  assert.equal((await anonymous.get(systems)).status(), 401);
  assert.equal((await stale.get(systems)).status(), 403);
  assert.equal((await member.post(systems, { data: input })).status(), 403);
  const system = await json(await admin.post(systems, { data: input }));
  const systemUrl = `${systems}/${system.id}`;
  assert.equal((await admin.post(systems, { data: input })).status(), 409);
  assert.equal(
    (
      await admin.post(systems, { data: { ...input, provider: "unsupported" } })
    ).status(),
    400,
  );
  const client = await json(
    await admin.post("/api/clients", {
      data: { name: "Ticket fixtures", description: "" },
    }),
    201,
  );
  const project = await json(
    await admin.post("/api/projects", {
      data: { clientId: client.id, name: "Ticket fixtures", description: "" },
    }),
    201,
  );
  const base = `/api/projects/${project.id}/ticketing`,
    association = { systemId: system.id, externalProject: "7" };
  for (const [actor, status] of [
    [anonymous, 401],
    [stale, 403],
    [member, 404],
  ] as const)
    assert.equal((await actor.get(base)).status(), status);
  assert.equal((await admin.post(base, { data: association })).status(), 409);
  const revision = (await json(await admin.get(`/api/projects/${project.id}`)))
    .revision;
  await json(
    await admin.post(`/api/projects/${project.id}/people/add`, {
      data: { revision, personId: memberId },
    }),
  );
  assert.equal((await member.post(base, { data: association })).status(), 403);
  const wrong = await admin.post(systemUrl, {
    data: { action: "credential", key: "bad-fixture" },
  });
  assert.equal(wrong.status(), 502);
  assert.ok(!(await wrong.text()).includes("fixture-redmine-secret"));
  await json(
    await admin.post(systemUrl, {
      data: { action: "credential", key: "fixture-redmine-admin" },
    }),
  );
  const encrypted = (
    await db.query(
      "SELECT key_encrypted FROM forgia_ticketing_credential WHERE system_id=$1",
      [system.id],
    )
  ).rows[0].key_encrypted as Buffer;
  assert.ok(!encrypted.includes(Buffer.from("fixture-redmine-admin")));
  assert.equal(
    (await json(await member.get(systems))).items.find(
      (s: { id: string }) => s.id === system.id,
    ).hasCredential,
    false,
  );
  await json(
    await member.post(systemUrl, {
      data: { action: "credential", key: "fixture-redmine-member" },
    }),
  );
  const projects = await json(
    await member.post(systemUrl, {
      data: { action: "projects", q: "Fix", page: 1 },
    }),
  );
  assert.deepEqual(projects.items, [
    { id: "7", name: "Fixture", identifier: "fixture" },
  ]);
  assert.equal(projects.total, 1);
  assert.equal(
    (
      await json(
        await member.post(systemUrl, {
          data: { action: "projects", q: "Missing", page: 1 },
        }),
      )
    ).total,
    0,
  );
  const connection = await json(await admin.post(base, { data: association }));
  const url = `${base}/${connection.id}`;
  assert.equal((await admin.post(base, { data: association })).status(), 409);
  assert.equal(
    (await member.post(systemUrl, { data: { action: "delete" } })).status(),
    403,
  );
  assert.equal(
    (await admin.post(systemUrl, { data: { action: "delete" } })).status(),
    409,
  );
  const list = await json(await member.get(base));
  assert.equal(list.items[0].systemId, system.id);
  assert.equal(list.items[0].hasCredential, true);
  assert.ok(!JSON.stringify(list).includes("fixture-redmine-member"));
  const search = { action: "search", q: "", page: 1, pageSize: 10 };
  const statuses = await json(
    await member.post(url, { data: { action: "statuses" } }),
  );
  assert.deepEqual(
    statuses.items.map((item: { id: string }) => item.id),
    ["1", "2"],
  );
  assert.equal(
    (await json(await member.post(url, { data: { ...search, statusId: "3" } })))
      .total,
    0,
  );
  assert.equal(
    (await json(await member.post(url, { data: { ...search, statusId: "2" } })))
      .total,
    3,
  );
  assert.equal(
    (await member.post(url, { data: { ...search, statusId: "999" } })).status(),
    400,
  );
  const result = await json(await admin.post(url, { data: search }));
  assert.equal(result.total, 23);
  assert.equal(result.items.length, 10);
  assert.ok(!JSON.stringify(result).includes("api_key"));
  assert.equal(
    (await json(await admin.post(url, { data: { ...search, page: 2 } })))
      .items[0].id,
    "11",
  );
  assert.equal(
    (
      await json(
        await member.post(url, { data: { ...search, q: "ticket 23" } }),
      )
    ).total,
    1,
  );
  const second = await json(
    await admin.post("/api/projects", {
      data: { clientId: client.id, name: "Reused system", description: "" },
    }),
    201,
  );
  const secondBase = `/api/projects/${second.id}/ticketing`;
  const secondConnection = await json(
    await admin.post(secondBase, { data: association }),
  );
  const secondUrl = `${secondBase}/${secondConnection.id}`;
  const associatedProjects = `/api/projects?state=all&ticketingSystemId=${system.id}&pageSize=10&page=1`;
  assert.equal((await anonymous.get(associatedProjects)).status(), 401);
  assert.equal((await stale.get(associatedProjects)).status(), 403);
  const adminProjects = await json(await admin.get(associatedProjects));
  assert.equal(adminProjects.total, 2);
  assert.deepEqual(
    new Set(adminProjects.items.map((item: { id: string }) => item.id)),
    new Set([project.id, second.id]),
  );
  const memberProjects = await json(await member.get(associatedProjects));
  assert.equal(memberProjects.total, 1);
  assert.equal(memberProjects.items[0].id, project.id);
  assert.equal(
    (await json(await admin.get(`${associatedProjects}&q=Reused`))).total,
    1,
  );
  assert.equal(
    (await admin.get("/api/projects?ticketingSystemId=invalid")).status(),
    400,
  );
  assert.equal((await admin.post(secondUrl, { data: search })).status(), 200);
  assert.equal(
    (
      await admin.post(`${secondBase}/${connection.id}`, { data: search })
    ).status(),
    404,
  );
  const pending = member.post(url, { data: { ...search, q: "__slow__" } });
  await new Promise((resolve) => setTimeout(resolve, 150));
  await json(
    await member.post(systemUrl, { data: { action: "remove-credential" } }),
  );
  assert.equal((await pending).status(), 409);
  assert.equal((await member.post(url, { data: search })).status(), 409);
  assert.equal((await admin.post(url, { data: search })).status(), 200);
  await db.query(
    "UPDATE public.forgia_organization_member SET is_admin=true WHERE person_id=$1 AND organization_id='00000000-0000-4000-8000-000000000001'",
    [memberId],
  );
  const delegated = await json(
    await member.post(systems, {
      data: { ...input, name: "Delegated", url: "https://example.test/" },
    }),
  );
  assert.equal((await member.post(base, { data: association })).status(), 409);
  await json(
    await member.post(`${systems}/${delegated.id}`, {
      data: { action: "delete" },
    }),
  );
  await db.query(
    "UPDATE public.forgia_organization_member SET is_admin=false WHERE person_id=$1 AND organization_id='00000000-0000-4000-8000-000000000001'",
    [memberId],
  );
  const company = await json(
      await admin.post("/api/companies", {
        data: { name: "Ticket isolated company" },
      }),
      201,
    ),
    headers = { "x-forgia-company": company.id };
  assert.equal(
    (await json(await admin.get(systems, { headers }))).items.length,
    0,
  );
  assert.equal(
    (
      await admin.post(systemUrl, {
        headers,
        data: { action: "projects", q: "", page: 1 },
      })
    ).status(),
    404,
  );
  assert.equal((await admin.get(base, { headers })).status(), 404);
  const isolated = await json(
    await admin.post(systems, { headers, data: input }),
  );
  await json(
    await admin.post(`${systems}/${isolated.id}`, {
      headers,
      data: { action: "credential", key: "fixture-redmine-admin" },
    }),
  );
  assert.equal(
    (
      await json(
        await admin.post(`${systems}/${isolated.id}`, {
          headers,
          data: { action: "projects", q: "", page: 1 },
        }),
      )
    ).total,
    22,
  );
  assert.equal(
    (
      await admin.post(`${systems}/${isolated.id}`, {
        data: { action: "projects", q: "", page: 1 },
      })
    ).status(),
    404,
  );
  await json(await admin.post(url, { data: { action: "disconnect" } }));
  assert.equal((await admin.post(secondUrl, { data: search })).status(), 200);
  assert.equal(
    (
      await db.query(
        "SELECT 1 FROM forgia_ticketing_credential WHERE system_id=$1",
        [system.id],
      )
    ).rowCount,
    1,
  );
  await json(await admin.post(secondUrl, { data: { action: "disconnect" } }));
  await json(await admin.post(systemUrl, { data: { action: "delete" } }));
  assert.equal(
    (
      await db.query(
        "SELECT 1 FROM forgia_ticketing_credential WHERE system_id=$1",
        [system.id],
      )
    ).rowCount,
    0,
  );
}
