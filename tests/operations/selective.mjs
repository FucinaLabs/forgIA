import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID, randomBytes } from "node:crypto";
import { join } from "node:path";
import {
  mkdir,
  mkdtemp,
  access,
  readFile,
  writeFile,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { cluster, provision, appSecret } from "./cluster.mjs";

const root = await mkdtemp(join(tmpdir(), "forgia-selective-"));
const id = randomUUID(),
  other = randomUUID(),
  project = randomUUID(),
  client = randomUUID(),
  impl = randomUUID();
const schema = "organization_" + id.replaceAll("-", "");
const bootstrap = "00000000-0000-4000-8000-000000000001";
const first = join(root, "default.bin");
const archive = join(root, "tenant.bin");
const key = randomBytes(32).toString("hex");
const setup = async (path) => {
  for (const dir of [
    "files",
    "repos",
    "pi-sessions",
    "impl-sessions",
    "workspaces",
  ])
    await mkdir(join(path, dir), { recursive: true });
};
function action(
  mode,
  url,
  dir,
  output = archive,
  archiveKey = key,
  tenant = id,
) {
  execFileSync(
    process.execPath,
    ["scripts/tenant-archive.mjs", mode, tenant, output],
    {
      stdio: "pipe",
      timeout: 90000,
      env: {
        PATH: process.env.PATH,
        FORGIA_MAINTENANCE_URL: url,
        FORGIA_OFFLINE_ROOT: dir,
        FORGIA_OFFLINE_CONFIRM: tenant,
        FORGIA_ARCHIVE_KEY: archiveKey,
        FORGIA_RESTORE_ADMIN: "fixture-admin",
        FORGIA_DB_APP_PASSWORD: appSecret,
      },
    },
  );
}
const data = "tenant-private-" + randomUUID();
try {
  await cluster(async ({ run, maintenance }) => {
    const dir = join(root, "source");
    await setup(dir);
    await run(async (db) => {
      await Promise.all([provision(db, id), provision(db, other)]);
      await db.query(
        "INSERT INTO organization_default.forgia_instance(id,name) VALUES(1,'First')",
      );
      await db.query(
        "SELECT setval('public.forgia_implementation_step_identity',2500)",
      );
      await db.query(
        `INSERT INTO ${schema}.forgia_client(id,name) VALUES($1,$2)`,
        [client, data],
      );
      await db.query(
        `INSERT INTO ${schema}.forgia_project(id,client_id,name) VALUES($1,$2,'Project')`,
        [project, client],
      );
      await db.query(
        `INSERT INTO ${schema}.forgia_implementation(id,project_id,owner_id,connection_revision,system_revision,external_ticket_id,ticket_snapshot,branch_name,state,current_phase,max_review_cycles,timeout_ms,default_provider,default_model,ai_exclusion_policy)
 VALUES ($1,$2,'fixture-admin',0,0,'ticket','{}','fixture','running','coder',2,120000,'openai','fixture','{}')`,
        [impl, project],
      );
      await db.query(
        `INSERT INTO public.forgia_implementation_job(id,organization_id,project_id,implementation_id,owner_id,kind,state,deadline_at) VALUES(gen_random_uuid(),$1,$2,$3,'fixture-admin','initial','queued',now())`,
        [id, project, impl],
      );
    });
    for (const path of [
      "files/impl-git/" + id,
      "files/logos/" + id,
      "files/logos/" + other,
      "impl-sessions/" + impl,
      "workspaces/" + id,
    ]) {
      await mkdir(join(dir, path), { recursive: true });
      await writeFile(join(dir, path, "test"), data);
    }
    action("export", maintenance, dir, first, key, bootstrap);
    action("export", maintenance, dir);
    assert.ok(!(await readFile(archive)).includes(Buffer.from(data)));
    assert.throws(() => action("retire", maintenance, dir));
    await run((db) =>
      db.query(
        `CREATE VIEW public.dependency_probe AS SELECT id FROM ${schema}.forgia_client`,
      ),
    );
    assert.throws(() =>
      action("retire", maintenance, dir, join(root, "blocked.bin")),
    );
    await access(join(dir, "files/logos", id, "test"));
    await run((db) => db.query("DROP VIEW public.dependency_probe"));
    action("retire", maintenance, dir, join(root, "retired.bin"));
    await assert.rejects(access(join(dir, "files/logos", id)));
    await access(join(dir, "files/logos", other, "test"));
    await run(async (db) => {
      assert.equal(
        (
          await db.query(
            "SELECT id FROM public.forgia_organization WHERE id=$1",
            [id],
          )
        ).rowCount,
        0,
      );
      assert.equal(
        (
          await db.query(
            "SELECT id FROM public.forgia_organization WHERE id=$1",
            [other],
          )
        ).rowCount,
        1,
      );
    });
  });
  await cluster(async ({ run, maintenance, migrate }) => {
    const dir = join(root, "dest");
    await setup(dir);
    // An older migration image must never relabel newer data as compatible.
    for (const scope of ["public", "organization_default"]) {
      await run((db) =>
        db.query(
          `INSERT INTO ${scope}.forgia_migration(name,checksum) VALUES ('999_future.sql','future')`,
        ),
      );
      assert.throws(migrate);
      await run((db) =>
        db.query(
          `DELETE FROM ${scope}.forgia_migration WHERE name='999_future.sql'`,
        ),
      );
      migrate();
    }
    action("restore", maintenance, dir, first, key, bootstrap);
    await run(async (db) => {
      assert.equal(
        (
          await db.query(
            "SELECT name FROM organization_default.forgia_instance",
          )
        ).rows[0].name,
        "First",
      );
      assert.equal(
        (
          await db.query(
            "SELECT nextval('public.forgia_implementation_step_identity')::int AS n",
          )
        ).rows[0].n,
        2501,
      );
    });
    assert.throws(() =>
      action(
        "restore",
        maintenance,
        dir,
        archive,
        randomBytes(32).toString("hex"),
      ),
    );
    action("restore", maintenance, dir);
    assert.throws(() => action("restore", maintenance, dir));
    await run(async (db) => {
      assert.equal(
        (await db.query(`SELECT name FROM ${schema}.forgia_client`)).rows[0]
          .name,
        data,
      );
      assert.equal(
        (await db.query(`SELECT state FROM ${schema}.forgia_implementation`))
          .rows[0].state,
        "paused",
      );
      assert.equal(
        (
          await db.query(
            "SELECT state FROM public.forgia_implementation_job WHERE organization_id=$1",
            [id],
          )
        ).rows[0].state,
        "cancelled",
      );
      assert.equal(
        (
          await db.query(
            "SELECT id FROM public.forgia_organization WHERE id=$1",
            [other],
          )
        ).rowCount,
        0,
      );
    });
    assert.equal(
      await readFile(join(dir, "impl-sessions", impl, "test"), "utf8"),
      data,
    );
    await assert.rejects(access(join(dir, "files/logos", other)));
  });
  console.log("Selective export, retirement and isolated restore passed.");
} finally {
  await rm(root, { recursive: true, force: true });
}
