import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type pg from "pg";
import type { APIRequestContext, APIResponse } from "@playwright/test";
import type {
  RoleAssignments,
  RoleAssignmentsInput,
} from "../../../shared/types/assignments";

async function json(response: APIResponse, status = 200) {
  assert.equal(response.status(), status, await response.text());
  return response.json();
}
async function verifyMigration(db: pg.Pool) {
  const client = await db.connect();
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  const clientId = randomUUID();
  try {
    await client.query("BEGIN");
    for (const [index, id] of ids.entries())
      await client.query(
        'INSERT INTO public."user"(id,name,email) VALUES($1,$2,$3)',
        [id, `Migration fixture ${index}`, `${id}@example.test`],
      );
    await client.query("CREATE SCHEMA fixed_role_fixture");
    await client.query("SET LOCAL search_path=fixed_role_fixture,public");
    await client.query(
      'CREATE VIEW fixed_role_fixture."user" AS SELECT *,"isAdmin" AS "isInstallationAdmin" FROM public."user"',
    );
    for (const table of [
      "forgia_client",
      "forgia_project",
      "forgia_client_capability",
      "forgia_project_capability",
      "forgia_global_person_capability",
      "forgia_project_person_capability",
      "forgia_client_person_capability",
      "forgia_global_person_profile",
      "forgia_project_person_profile",
      "forgia_global_profile_capability",
      "forgia_project_profile_capability",
      "forgia_global_profile",
      "forgia_project_profile",
      "forgia_system_role_capability",
      "forgia_global_access_state",
      "forgia_project_person",
      "forgia_project_exclusion",
      "forgia_audit",
    ])
      await client.query(
        `CREATE TABLE fixed_role_fixture.${table} (LIKE organization_default.${table} INCLUDING ALL)`,
      );
    await client.query(
      "CREATE VIEW fixed_role_fixture.forgia_project_participation AS SELECT project_id,person_id FROM fixed_role_fixture.forgia_project_person WHERE direct",
    );
    await client.query(
      "INSERT INTO fixed_role_fixture.forgia_client_capability SELECT * FROM organization_default.forgia_client_capability",
    );
    await client.query(
      "INSERT INTO fixed_role_fixture.forgia_project_capability SELECT * FROM organization_default.forgia_project_capability",
    );
    await client.query(
      "INSERT INTO fixed_role_fixture.forgia_client(id,name) VALUES($1,'Migration fixture')",
      [clientId],
    );
    await client.query(
      "INSERT INTO fixed_role_fixture.forgia_client_person_capability(client_id,person_id,capability_id,effect) SELECT $1,$2,id,'allow' FROM fixed_role_fixture.forgia_client_capability",
      [clientId, ids[0]],
    );
    await client.query(
      "INSERT INTO fixed_role_fixture.forgia_client_person_capability(client_id,person_id,capability_id,effect) VALUES($1,$2,'client.update','allow')",
      [clientId, ids[1]],
    );
    await client.query(
      "INSERT INTO fixed_role_fixture.forgia_global_person_capability(person_id,capability_id,effect) VALUES($1,'clients.view','deny')",
      [ids[2]],
    );
    const sql = (
      await readFile("server/database/migrations/029_fixed_roles.sql", "utf8")
    ).replaceAll('REFERENCES "user"(id)', 'REFERENCES public."user"(id)');
    await client.query(sql);
    assert.deepEqual(
      (
        await client.query(
          "SELECT person_id FROM fixed_role_fixture.forgia_client_manager",
        )
      ).rows.map((row) => row.person_id),
      [ids[0]],
    );
    assert.equal(
      (
        await client.query('SELECT "isAdmin" FROM public."user" WHERE id=$1', [
          ids[0],
        ])
      ).rows[0].isAdmin,
      false,
    );
    for (const id of ids.slice(1))
      assert.equal(
        (
          await client.query(
            'SELECT "isAdmin" FROM public."user" WHERE id=$1',
            [id],
          )
        ).rows[0].isAdmin,
        true,
      );
    assert.equal(
      (
        await client.query(
          "SELECT 1 FROM fixed_role_fixture.forgia_global_person_capability",
        )
      ).rowCount,
      0,
    );
    assert.equal(
      (
        await client.query(
          "SELECT 1 FROM fixed_role_fixture.forgia_client_person_capability",
        )
      ).rowCount,
      0,
    );
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
}

export async function verifyFixedRoles(input: {
  db: pg.Pool;
  admin: APIRequestContext;
  member: APIRequestContext;
  anonymous: APIRequestContext;
  stale: APIRequestContext;
  adminId: string;
  memberId: string;
}) {
  const { db, admin, member, anonymous, stale, adminId, memberId } = input;
  await verifyMigration(db);
  const companyId = (await json(await admin.get("/api/identity"))).companyId;
  const path = `/api/admin/people/${memberId}/roles`;
  const read = async (actor = admin, headers?: Record<string, string>) =>
    (await json(await actor.get(path, { headers }))) as RoleAssignments;
  const save = async (
    patch: Partial<RoleAssignmentsInput>,
    actor = admin,
    headers?: Record<string, string>,
    status = 200,
  ) => {
    const current = await read(admin, headers);
    return json(
      await actor.put(path, {
        headers,
        data: { ...current.assignments, ...patch },
      }),
      status,
    );
  };
  for (const [actor, status] of [
    [anonymous, 401],
    [stale, 403],
    [member, 403],
  ] as const)
    assert.equal((await actor.get(path)).status(), status);
  const catalog = await json(await admin.get("/api/admin/roles"));
  assert.deepEqual(catalog.items, []);
  assert.equal(catalog.systemRoles.length, 5);
  assert.ok(
    catalog.systemRoles.some(
      (role: { id: string }) => role.id === "system-client-manager",
    ),
  );
  assert.equal(
    (
      await admin.post("/api/admin/roles", {
        data: {
          scope: "company",
          name: "Removed granular role",
          capabilityIds: [],
        },
      })
    ).status(),
    410,
  );
  assert.equal(
    (
      await admin.put("/api/admin/roles/system/system-project-admin", {
        data: { revision: 1, capabilityIds: [] },
      })
    ).status(),
    410,
  );
  const clientIds: string[] = [];
  const projectIds: string[] = [];
  try {
    for (const name of ["Fixed roles A", "Fixed roles B"]) {
      const client = await json(
        await admin.post("/api/clients", { data: { name, description: "" } }),
        201,
      );
      clientIds.push(client.id);
      for (const suffix of ["one", "two"]) {
        const project = await json(
          await admin.post("/api/projects", {
            data: {
              clientId: client.id,
              name: `${name} ${suffix}`,
              description: "",
            },
          }),
          201,
        );
        projectIds.push(project.id);
      }
    }
    const [first, second, other] = projectIds as [
      string,
      string,
      string,
      string,
    ];
    const detail = async (id: string, actor = admin) =>
      json(await actor.get(`/api/projects/${id}`));
    const change = async (
      id: string,
      actor: APIRequestContext,
      status: number,
    ) => {
      const project = await detail(id, admin);
      return json(
        await actor.patch(`/api/projects/${id}`, {
          data: {
            revision: project.revision,
            name: project.name,
            description: "Role fixture update",
          },
        }),
        status,
      );
    };
    await save({
      clientIds: [],
      projectAdminIds: [],
      projectParticipantIds: [],
      companyAdmin: false,
      installationAdmin: false,
    });
    assert.equal((await member.get("/api/projects")).status(), 403);
    await save({ projectParticipantIds: [first] });
    const participant = await detail(first, member);
    assert.deepEqual(participant.capabilities, []);
    assert.equal((await member.get(`/api/projects/${second}`)).status(), 404);
    assert.equal((await member.get(`/api/projects/${other}`)).status(), 404);
    assert.equal(
      (await member.get(`/api/clients/${clientIds[0]}`)).status(),
      200,
    );
    assert.equal(
      (await member.get(`/api/clients/${clientIds[1]}`)).status(),
      404,
    );
    await change(first, member, 403);
    assert.equal(
      (
        await member.post("/api/clients", {
          data: { name: "Forbidden", description: "" },
        })
      ).status(),
      403,
    );
    assert.equal(
      (await member.get(`/api/projects/${first}/participants`)).status(),
      200,
    );
    assert.equal(
      (
        await member.post(`/api/projects/${first}/people/add`, {
          data: { revision: participant.revision, personId: adminId },
        })
      ).status(),
      403,
    );
    const staleDraft = (await read()).assignments;
    await save({ projectAdminIds: [first], projectParticipantIds: [] });
    assert.equal((await admin.put(path, { data: staleDraft })).status(), 409);
    await change(first, member, 200);
    assert.equal((await member.get(`/api/projects/${second}`)).status(), 404);
    assert.equal((await member.get("/api/admin/overview")).status(), 403);
    assert.equal(
      (
        await member.post(`/api/admin/people/${memberId}/admin`, {
          data: { isAdmin: true },
        })
      ).status(),
      403,
    );
    assert.equal(
      (
        await admin.put(`/api/projects/${first}/people/${memberId}`, {
          data: { revision: 0, profileIds: [], overrides: [] },
        })
      ).status(),
      410,
    );
    // Residual historical grants and denials no longer affect authorization.
    await db.query(
      "INSERT INTO forgia_global_person_capability(person_id,capability_id,effect) VALUES($1,'clients.create','allow') ON CONFLICT(person_id,capability_id) DO UPDATE SET effect='allow'",
      [memberId],
    );
    await db.query(
      "INSERT INTO forgia_project_person_capability(project_id,person_id,capability_id,effect) VALUES($1,$2,'project.update','deny')",
      [first, memberId],
    );
    await change(first, member, 200);
    assert.equal(
      (
        await member.post("/api/clients", {
          data: { name: "Still forbidden", description: "" },
        })
      ).status(),
      403,
    );
    await db.query(
      "DELETE FROM forgia_global_person_capability WHERE person_id=$1",
      [memberId],
    );
    await db.query(
      "DELETE FROM forgia_project_person_capability WHERE person_id=$1",
      [memberId],
    );
    await save({ projectAdminIds: [], projectParticipantIds: [first] });
    const access = await json(
      await admin.get(`/api/clients/${clientIds[0]}/access`),
    );
    await json(
      await admin.put(`/api/clients/${clientIds[0]}/people/${memberId}`, {
        data: { revision: access.revision, isManager: true },
      }),
    );
    await change(second, member, 200);
    assert.equal((await member.get(`/api/projects/${other}`)).status(), 404);
    assert.equal((await member.get("/api/admin/overview")).status(), 403);
    const members = await json(
      await admin.get("/api/admin/roles/client/system-client-manager/people"),
    );
    assert.ok(
      members.items.some(
        (person: { id: string; clients: { id: string }[] }) =>
          person.id === memberId &&
          person.clients.some((client) => client.id === clientIds[0]),
      ),
    );
    // A queued mutation rechecks the manager appointment after the lock.
    const lock = await db.connect();
    try {
      await lock.query("BEGIN");
      await lock.query("SELECT pg_advisory_xact_lock(50481501)");
      const pending = member.post("/api/projects", {
        data: {
          clientId: clientIds[0],
          name: "Must not be created",
          description: "",
        },
      });
      let waiting = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        if (
          (
            await db.query(
              "SELECT 1 FROM pg_locks WHERE locktype='advisory' AND objid=50481501 AND NOT granted",
            )
          ).rowCount
        ) {
          waiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.ok(waiting, "Mutation waits for the authorization lock");
      await lock.query(
        "DELETE FROM forgia_client_manager WHERE person_id=$1 AND client_id=$2",
        [memberId, clientIds[0]],
      );
      await lock.query("COMMIT");
      assert.equal((await pending).status(), 403);
    } finally {
      await lock.query("ROLLBACK");
      lock.release();
    }
    assert.equal((await member.get(`/api/projects/${second}`)).status(), 404);
    assert.equal((await member.get(`/api/projects/${first}`)).status(), 200);
    await save({ clientIds: [clientIds[0]!] });
    const beforeRemove = (await read()).assignments;
    const managerAccess = await json(
      await admin.get(`/api/clients/${clientIds[0]}/access`),
    );
    await json(
      await admin.delete(`/api/clients/${clientIds[0]}/people/${memberId}`, {
        data: { revision: managerAccess.revision },
      }),
    );
    assert.equal((await admin.put(path, { data: beforeRemove })).status(), 409);
    await save({ companyAdmin: true });
    await change(other, member, 200);
    assert.equal((await member.get("/api/admin/overview")).status(), 200);
    const forbiddenInstallation = {
      ...(await read()).assignments,
      installationAdmin: true,
    };
    assert.equal(
      (await member.put(path, { data: forbiddenInstallation })).status(),
      403,
    );
    assert.equal(
      (
        await member.post("/api/companies", {
          data: { name: "Forbidden company" },
        })
      ).status(),
      403,
    );
    // Other company IDs are never accepted as local assignment targets.
    const foreign = await json(
      await admin.post("/api/companies", {
        data: { name: "Fixed roles isolation" },
      }),
      201,
    );
    const foreignHeaders = { "x-forgia-company": foreign.id };
    const foreignClient = await json(
      await admin.post("/api/clients", {
        headers: foreignHeaders,
        data: { name: "Foreign fixed client", description: "" },
      }),
      201,
    );
    const crossOrganizationDraft = await json(
      await admin.get(`/api/admin/people/${adminId}/roles`),
    );
    assert.equal(
      (
        await admin.put(`/api/admin/people/${adminId}/roles`, {
          headers: foreignHeaders,
          data: crossOrganizationDraft.assignments,
        })
      ).status(),
      409,
    );
    assert.equal(
      (await member.get("/api/clients", { headers: foreignHeaders })).status(),
      403,
    );
    await save({ clientIds: [foreignClient.id] }, admin, undefined, 400);
    assert.equal(
      (await member.get(`/api/clients/${foreignClient.id}`)).status(),
      404,
    );
    await save({
      companyAdmin: false,
      projectParticipantIds: [],
      projectAdminIds: [],
      clientIds: [],
    });
    const adminState = await json(
      await admin.get(`/api/admin/people/${adminId}/roles`),
    );
    assert.equal(
      (
        await admin.put(`/api/admin/people/${adminId}/roles`, {
          data: { ...adminState.assignments, installationAdmin: false },
        })
      ).status(),
      409,
    );
    await save({ installationAdmin: true });
    assert.equal(
      (await member.get("/api/clients", { headers: foreignHeaders })).status(),
      200,
    );
    await save({ installationAdmin: false });
    assert.equal(
      (await member.get("/api/clients", { headers: foreignHeaders })).status(),
      403,
    );
    assert.equal((await member.get("/api/projects")).status(), 403);
  } finally {
    await db.query('UPDATE public."user" SET "isAdmin"=false WHERE id=$1', [
      memberId,
    ]);
    await db.query(
      "UPDATE public.forgia_organization_member SET is_admin=false WHERE person_id=$1",
      [memberId],
    );
    await db.query("DELETE FROM forgia_client_manager WHERE person_id=$1", [
      memberId,
    ]);
    await db.query("DELETE FROM forgia_project_person WHERE person_id=$1", [
      memberId,
    ]);
    await db.query("DELETE FROM forgia_project WHERE id=ANY($1::uuid[])", [
      projectIds,
    ]);
    await db.query("DELETE FROM forgia_client WHERE id=ANY($1::uuid[])", [
      clientIds,
    ]);
  }
  assert.equal((await admin.get("/api/identity")).status(), 200);
  assert.equal(companyId, "00000000-0000-4000-8000-000000000001");
}
