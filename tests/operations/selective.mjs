import pg from "pg";
import { claimNextFairJob } from "../../server/domains/implementations/scheduler.ts";
import { runHousekeeping } from "../../server/domains/organizations/housekeeping.ts";
import { closeDatabases } from "../../server/lib/database.ts";
import {
  runPeriodic,
  dueOrganizations,
  finishWork,
  recoveryTargets,
  schedulePolicyChange,
} from "../../server/lib/periodic.ts";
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
  await cluster(async ({ run, maintenance, web, scheduler, migrate }) => {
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
    const url = new URL(web);
    url.username = "forgia_scheduler";
    url.password = scheduler;
    const worker = new pg.Pool({ connectionString: url.href });
    const app = new pg.Pool({ connectionString: web });
    try {
      const unexpected = async () => assert.fail("duplicate periodic work");
      assert.equal(
        await runPeriodic(app, "cleanup", async () => {
          assert.equal(
            await runPeriodic(worker, "cleanup", unexpected, true),
            false,
          );
        }),
        true,
      );
      assert.equal(await runPeriodic(worker, "cleanup", unexpected), false);
      await assert.rejects(
        runPeriodic(worker, "recovery", async () => {
          throw Error("interrupted");
        }),
        /interrupted/,
      );
      assert.equal(await runPeriodic(app, "recovery", async () => {}), true);
      await assert.rejects(
        worker.query(`SELECT id FROM ${schema}.forgia_implementation`),
        { code: "42501" },
      );
      await run(async (db) => {
        const target = async () =>
          (await dueOrganizations(app)).find((o) => o.id === id);
        const initial = await target();
        await db.query(
          `UPDATE ${schema}.forgia_implementation SET state='pushing', updated_at=now()-interval '16 minutes'`,
        );
        await finishWork(app, initial, 3600);
        assert.ok(await target());
        assert.deepEqual(await recoveryTargets(worker), [
          { id, schema_name: schema, database_key: "local" },
        ]);
        await db.query(
          "UPDATE public.forgia_organization SET maintenance=true WHERE id=$1",
          [id],
        );
        assert.equal(await target(), undefined);
        assert.deepEqual(await recoveryTargets(worker), []);
        await db.query(
          "UPDATE public.forgia_organization SET maintenance=false WHERE id=$1",
          [id],
        );
        await db.query(
          `UPDATE ${schema}.forgia_implementation SET state='running',updated_at=now()`,
        );
        assert.deepEqual(await recoveryTargets(worker), []);
        await finishWork(app, await target(), 3600);
        assert.equal(await target(), undefined);
        await schedulePolicyChange(app, "new-policy");
        assert.ok(await target());
        Object.assign(process.env, {
          DATABASE_URL: web,
          FORGIA_DB_SCHEDULER_PASSWORD: scheduler,
          BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
          FORGIA_BOOTSTRAP_TOKEN: randomBytes(32).toString("hex"),
          FORGIA_FILES_DIR: join(dir, "files"),
          FORGIA_REPOS_DIR: join(dir, "repos"),
          FORGIA_IMPL_WORKSPACES_DIR: join(dir, "workspaces"),
        });
        try {
          await db.query(
            "UPDATE public.forgia_organization SET maintenance=true WHERE id=$1",
            [other],
          );
          await db.query(
            `INSERT INTO public.forgia_implementation_job(id,organization_id,project_id,implementation_id,owner_id,kind,state,deadline_at,lease_expires_at)
            VALUES(gen_random_uuid(),$1,gen_random_uuid(),gen_random_uuid(),'fixture-admin','initial','running',now(),now()+interval '10 minutes')`,
            [other],
          );
          assert.equal(await claimNextFairJob(), null);
          await db.query(
            "UPDATE public.forgia_implementation_job SET lease_expires_at=now()-interval '1 minute' WHERE organization_id=$1",
            [other],
          );
          assert.equal(
            (
              await db.query(
                "SELECT public.forgia_outstanding_count()::int AS n",
              )
            ).rows[0].n,
            1,
          );
          assert.equal((await claimNextFairJob())?.organization_id, id);
          await db.query(
            "DELETE FROM public.forgia_implementation_job WHERE organization_id=$1",
            [other],
          );
          await db.query(
            "UPDATE public.forgia_implementation_job SET state='queued',worker_id=NULL,lease_token=NULL,lease_expires_at=NULL WHERE organization_id=$1",
            [id],
          );
          await db.query(
            "UPDATE public.forgia_organization SET maintenance=false WHERE id=$1",
            [other],
          );
          await runHousekeeping();
          assert.equal(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM public.forgia_housekeeping WHERE due_at>now()+interval '30 minutes'",
              )
            ).rows[0].n,
            3,
          );
        } finally {
          await closeDatabases();
        }
        const ledger = `${schema}.forgia_migration`;
        const filter = "WHERE name='074_work_triggers.sql'";
        const checksum = (
          await db.query(`SELECT checksum FROM ${ledger} ${filter}`)
        ).rows[0].checksum;
        await db.query(`UPDATE ${ledger} SET checksum='fault' ${filter}`);
        migrate();
        const serving = async () =>
          (
            await app.query(
              "SELECT id FROM public.forgia_serving_organization ORDER BY id",
            )
          ).rows.map((o) => o.id);
        assert.deepEqual(await serving(), [bootstrap, other].sort());
        await db.query(`UPDATE ${ledger} SET checksum=$1 ${filter}`, [
          checksum,
        ]);
        migrate();
        assert.equal((await serving()).length, 3);
      });
    } finally {
      await Promise.all([worker.end(), app.end()]);
    }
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
