import pg from "pg";
import assert from "node:assert/strict";
import { tenantLogin } from "../../server/lib/tenant-login";

export async function verifyTenantRoles(databaseUrl: string, second: string) {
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
