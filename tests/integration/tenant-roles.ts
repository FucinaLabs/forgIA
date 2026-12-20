import pg from "pg";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { loginVerifier, tenantLogin } from "../../server/lib/tenant-login";

export async function verifyTenantRoles(
  databaseUrl: string,
  second: string,
  actor: string,
) {
  const app = new URL(databaseUrl);
  app.username = "forgia_app";
  app.password = "fixture-app-credential-32-bytes-long";
  // Bypass the HTTP installation lock to exercise the SQL boundary itself.
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      const client = new pg.Client({ connectionString: app.href });
      const id = randomUUID();
      await client.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `SELECT public.forgia_provision($1,'Concurrent','',$2,$3)`,
          [id, loginVerifier(id, app.password), actor],
        );
        assert.equal(
          (
            await client.query(
              "SELECT migration_state FROM public.forgia_organization WHERE id=$1",
              [id],
            )
          ).rows[0].migration_state,
          "ready",
        );
      } finally {
        await client.query("ROLLBACK");
        await client.end();
      }
    }),
  );
  const ids = ["00000000-0000-4000-8000-000000000001", second];
  const schemas = [
    "organization_default",
    "organization_" + second.replaceAll("-", ""),
  ];
  for (const [index, id] of ids.entries()) {
    const url = new URL(databaseUrl);
    const { user, password } = tenantLogin(
      id,
      "fixture-app-credential-32-bytes-long",
    );
    url.username = user;
    url.password = password;
    const db = new pg.Client({ connectionString: url.href });
    await db.connect();
    try {
      const own = schemas[index]!,
        other = schemas[1 - index]!;
      const denied = async (sql: string) =>
        assert.rejects(db.query(sql), { code: "42501" });
      const role = (
        await db.query(
          "SELECT rolname,rolsuper,rolcreaterole,rolcreatedb,rolbypassrls FROM pg_roles WHERE rolname=current_user",
        )
      ).rows[0];
      assert.deepEqual(role, {
        rolname: user,
        rolsuper: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolbypassrls: false,
      });
      assert.equal(
        (await db.query(`SELECT name FROM ${own}.forgia_instance`)).rowCount,
        1,
      );
      await db.query("SELECT set_config('forgia.organization_id',$1,false)", [
        ids[1 - index],
      ]);
      assert.equal(
        (await db.query("SELECT public.forgia_tenant_id() AS id")).rows[0].id,
        id,
      );
      await denied(`SELECT * FROM ${other}.forgia_instance`);
      await denied(`UPDATE ${other}.forgia_instance SET name=name`);
      await denied(`SELECT * FROM ${other}."user"`);
      await denied(`CREATE TABLE ${own}.forbidden(id int)`);
      await denied(`DELETE FROM ${own}.forgia_migration`);
      await denied("SELECT * FROM public.session");
      await denied("SET ROLE forgia_owner");
      await denied("SET ROLE forgia_app");
      await denied(
        "SET ROLE forgia_org_" + ids[1 - index]!.replaceAll("-", ""),
      );
      await denied(
        `INSERT INTO public.forgia_repository_key(id,organization_id,identity_hash) VALUES(gen_random_uuid(),'${ids[1 - index]}','cross-tenant')`,
      );
      assert.equal(
        (
          await db.query(
            "SELECT count(*)::int AS n FROM public.forgia_organization_member WHERE organization_id<>$1",
            [id],
          )
        ).rows[0].n,
        0,
      );
    } finally {
      await db.end();
    }
  }
}
