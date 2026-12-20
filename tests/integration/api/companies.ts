import { verifyTenantRoles } from "../tenant-roles";
import { randomUUID } from "node:crypto";
import { encryptValue } from "../../../server/lib/encryption";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import type pg from "pg";
import type { APIRequestContext, APIResponse } from "@playwright/test";
import { upgradeDatabase } from "../../../server/lib/upgrade";
export async function verifyCompanies(input: {
  db: pg.Pool;
  admin: APIRequestContext;
  member: APIRequestContext;
  anonymous: APIRequestContext;
  stale: APIRequestContext;
  memberId: string;
}) {
  const { db, admin, member, anonymous, stale, memberId } = input;
  const json = async (response: APIResponse, status = 200) => {
    assert.equal(response.status(), status, await response.text());
    return response.json();
  };
  const identity = await json(await admin.get("/api/identity"));
  const first = identity.companyId;
  const createdDescription = "Descrizione dell'organizzazione di test";
  const company = await json(
    await admin.post("/api/companies", {
      data: {
        name: "Organization roles fixture",
        description: createdDescription,
      },
    }),
    201,
  );
  await verifyTenantRoles(
    process.env.FORGIA_TEST_DATABASE_URL!,
    company.id,
    identity.user.id,
  );
  const directory = async () =>
    (await json(await admin.get("/api/organizations"))).find(
      (row: { id: string }) => row.id === company.id,
    );
  assert.deepEqual(await directory(), {
    id: company.id,
    name: "Organization roles fixture",
    hasPhoto: false,
    revision: 0,
  });
  const upgrade = await db.connect();
  try {
    await upgrade.query("BEGIN");
    const scope = (
      await upgrade.query(
        "SELECT schema_name FROM public.forgia_organization WHERE id=$1",
        [company.id],
      )
    ).rows[0].schema_name;
    assert.match(scope, /^organization_[a-f0-9]+$/);
    await upgrade.query(`UPDATE "${scope}".forgia_instance SET name='Uncommitted';
       UPDATE "${scope}".forgia_organization_photo SET has_photo=true,revision=1`);
    assert.deepEqual(
      (
        await upgrade.query(
          "SELECT display_name,has_photo,photo_revision FROM public.forgia_organization WHERE id=$1",
          [company.id],
        )
      ).rows[0],
      { display_name: "Uncommitted", has_photo: true, photo_revision: 1 },
    );
    assert.equal((await directory()).name, "Organization roles fixture");
    const schemas = (
      await upgrade.query<{ id: string; schema_name: string }>(
        "SELECT id,schema_name FROM public.forgia_organization ORDER BY id",
      )
    ).rows;
    await upgrade.query(
      "ALTER TABLE public.forgia_organization DROP CONSTRAINT forgia_organization_schema_name_check",
    );
    for (const item of schemas) {
      assert.match(item.schema_name, /^organization_[a-z0-9_]+$/);
      const previous = item.schema_name.replace(/^organization_/, "company_");
      await upgrade.query(
        `ALTER SCHEMA "${item.schema_name}" RENAME TO "${previous}"`,
      );
      await upgrade.query(
        "UPDATE public.forgia_organization SET schema_name=$2 WHERE id=$1",
        [item.id, previous],
      );
    }
    await upgrade.query(
      "ALTER TABLE public.forgia_organization ADD CONSTRAINT forgia_company_schema_name_check CHECK (schema_name ~ '^company_[a-z0-9_]+$')",
    );
    const migration = await readFile(
      "server/database/migrations/045_organization_schemas.sql",
      "utf8",
    );
    await upgrade.query(migration);
    const after = (
      await upgrade.query(
        "SELECT id,schema_name FROM public.forgia_organization ORDER BY id",
      )
    ).rows;
    assert.deepEqual(after, schemas);
  } finally {
    await upgrade.query("ROLLBACK");
    upgrade.release();
  }
  const headers = { "x-forgia-company": company.id };
  const createdOverview = await json(
    await admin.get("/api/admin/overview", { headers }),
  );
  assert.equal(createdOverview.settings.description, createdDescription);
  for (const [field, value, restore] of [
    ["maintenance", true, false],
    ["database_key", "unknown", "local"],
  ] as const) {
    await db.query(
      "UPDATE public.forgia_organization SET " + field + "=$2 WHERE id=$1",
      [company.id, value],
    );
    try {
      assert.equal(
        (await admin.get("/api/clients", { headers })).status(),
        503,
      );
      assert.equal(
        (
          await admin.get("/api/clients", {
            headers: { "x-forgia-organization": first },
          })
        ).status(),
        200,
      );
      assert.equal(await directory(), undefined);
      assert.equal(
        (
          await admin.get("/api/organizations/" + company.id + "/photo")
        ).status(),
        404,
      );
    } finally {
      await db.query(
        "UPDATE public.forgia_organization SET " + field + "=$2 WHERE id=$1",
        [company.id, restore],
      );
    }
  }
  const updatedDescription = "Descrizione aggiornata dell'organizzazione";
  await json(
    await admin.patch("/api/admin/settings", {
      headers,
      data: { description: updatedDescription },
    }),
  );
  const updatedOverview = await json(
    await admin.get("/api/admin/overview", { headers }),
  );
  assert.equal(updatedOverview.settings.description, updatedDescription);
  const client = await json(
    await admin.post("/api/clients", {
      headers,
      data: { name: "Isolated company client", description: "" },
    }),
    201,
  );
  assert.equal(
    (await anonymous.get("/api/clients", { headers })).status(),
    401,
  );
  assert.equal((await stale.get("/api/clients", { headers })).status(), 403);
  assert.equal((await member.get("/api/clients", { headers })).status(), 403);
  assert.equal(
    (
      await admin.get(`/api/clients/${client.id}`, {
        headers: { "x-forgia-company": first },
      })
    ).status(),
    404,
  );
  await json(
    await admin.post(`/api/companies/${company.id}/members`, {
      data: { email: "luca@example.test", isAdmin: true },
    }),
  );
  assert.equal(
    (await member.get(`/api/clients/${client.id}`, { headers })).status(),
    200,
  );
  assert.equal(
    (
      await member.post("/api/companies", {
        headers,
        data: { name: "Not installation admin" },
      })
    ).status(),
    403,
  );
  assert.equal(
    (
      await member.get("/api/admin/audit?scope=installation", { headers })
    ).status(),
    403,
  );
  const diagnosticMarker = randomUUID();
  for (const scope of [first, company.id, null]) {
    await db.query(
      "INSERT INTO public.forgia_diagnostic(source,event,organization_id,details_encrypted) VALUES ('server',$1,$2,$3)",
      [
        diagnosticMarker,
        scope,
        encryptValue(
          JSON.stringify({
            schemaVersion: 2,
            kind: "handled",
            summary: `Scoped diagnostic ${scope || "global"}`,
            category: "connection",
            value: scope || "global",
          }),
          "diagnostic",
          scope || "installation",
        ),
      ],
    );
  }
  const organizationLogs = await json(
    await member.get(`/api/admin/diagnostics?q=${diagnosticMarker}`, {
      headers,
    }),
  );
  assert.equal(organizationLogs.total, 1);
  assert.equal(organizationLogs.items[0].details.value, company.id);
  assert.equal(organizationLogs.items[0].normalized.kind, "handled");
  const installationLogs = await json(
    await admin.get(`/api/admin/diagnostics?q=${diagnosticMarker}`, {
      headers,
    }),
  );
  assert.equal(installationLogs.total, 3);
  const filteredKind = await json(
    await admin.get(
      `/api/admin/diagnostics?q=${diagnosticMarker}&kind=unexpected`,
      { headers },
    ),
  );
  assert.equal(filteredKind.total, 0);
  const filteredSource = await json(
    await admin.get(
      `/api/admin/diagnostics?q=${diagnosticMarker}&source=interview`,
      { headers },
    ),
  );
  assert.equal(filteredSource.total, 0);
  assert.equal(
    (await anonymous.get("/api/admin/diagnostics", { headers })).status(),
    401,
  );
  assert.equal(
    (await stale.get("/api/admin/diagnostics", { headers })).status(),
    403,
  );
  const project = await json(
    await member.post("/api/projects", {
      headers,
      data: {
        clientId: client.id,
        name: "Organization project",
        description: "",
      },
    }),
    201,
  );
  assert.equal(
    (
      await member.get(`/api/projects/${project.id}`, {
        headers: { "x-forgia-company": first },
      })
    ).status(),
    404,
  );
  const resolve = `/api/navigation/resolve?kind=project&id=${project.id}`;
  assert.equal(
    (
      await json(
        await member.get(resolve, { headers: { "x-forgia-company": first } }),
      )
    ).companyId,
    company.id,
  );
  const lock = await db.connect();
  try {
    await lock.query("BEGIN");
    await lock.query("SELECT pg_advisory_xact_lock(50481501)");
    const pending = member.post("/api/clients", {
      headers,
      data: {
        name: "Must not be created after company revocation",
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
    assert.ok(waiting);
    await lock.query(
      "UPDATE public.forgia_organization_member SET is_admin=false WHERE organization_id=$1 AND person_id=$2",
      [company.id, memberId],
    );
    await lock.query("COMMIT");
    assert.equal((await pending).status(), 403);
  } finally {
    await lock.query("ROLLBACK");
    lock.release();
  }
  // The creator remains administrator of the explicitly created project only.
  assert.equal(
    (await member.get(`/api/projects/${project.id}`, { headers })).status(),
    200,
  );
  assert.equal(
    (await member.get("/api/admin/overview", { headers })).status(),
    403,
  );
  await db.query(
    "DELETE FROM public.forgia_organization_member WHERE organization_id=$1 AND person_id=$2",
    [company.id, memberId],
  );
  assert.equal(
    (await member.get(`/api/projects/${project.id}`, { headers })).status(),
    403,
  );
  const names = (await readdir("server/database/migrations")).filter((name) =>
    name.endsWith(".sql"),
  );
  const scripts = await Promise.all(
    names.map(async (name) => ({
      name,
      sql: await readFile(`server/database/migrations/${name}`, "utf8"),
    })),
  );
  const schemaRow = (
    await db.query(
      "SELECT schema_name FROM public.forgia_organization WHERE id=$1",
      [company.id],
    )
  ).rows[0];
  const ledger = '"' + schemaRow.schema_name + '".forgia_migration';
  const original = (
    await db.query(
      "SELECT checksum FROM " + ledger + " WHERE name='029_fixed_roles.sql'",
    )
  ).rows[0].checksum;
  await db.query(
    "UPDATE " +
      ledger +
      " SET checksum='damaged' WHERE name='029_fixed_roles.sql'",
  );
  await assert.rejects(upgradeDatabase(db, scripts), /incomplete/);
  assert.equal(
    (
      await db.query(
        "SELECT migration_state FROM public.forgia_organization WHERE id=$1",
        [company.id],
      )
    ).rows[0].migration_state,
    "failed",
  );
  assert.equal((await admin.get("/api/clients", { headers })).status(), 503);
  assert.equal(
    (
      await admin.get("/api/clients", {
        headers: { "x-forgia-organization": first },
      })
    ).status(),
    200,
  );
  await db.query(
    "UPDATE " + ledger + " SET checksum=$1 WHERE name='029_fixed_roles.sql'",
    [original],
  );
  await Promise.all([
    upgradeDatabase(db, scripts),
    upgradeDatabase(db, scripts),
  ]);
  assert.equal(
    (
      await db.query(
        "SELECT count(*)::int AS n FROM public.forgia_organization WHERE migration_state<>'ready'",
      )
    ).rows[0].n,
    0,
  );
  assert.equal(
    (await admin.get(`/api/clients/${client.id}`, { headers })).status(),
    200,
  );
  const schema = (
    await db.query(
      "SELECT schema_name FROM public.forgia_organization WHERE id=$1",
      [company.id],
    )
  ).rows[0].schema_name;
  assert.equal(
    (
      await db.query(
        `SELECT 1 FROM "${schema}".forgia_migration WHERE name='029_fixed_roles.sql'`,
      )
    ).rowCount,
    1,
  );
}
