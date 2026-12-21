import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { expect, type APIResponse } from "@playwright/test";
import {
  integrationExec,
  integrationFault,
} from "../../support/integration-container";

export async function verifyInterruptedLogos(
  db: pg.Pool,
  org: string,
  dir: string,
  write: () => Promise<APIResponse>,
) {
  const gate = await db.connect();
  const blocker = await db.connect();
  const list = () =>
    integrationExec("forgia", ["ls", "-A1", dir])
      .toString()
      .trim()
      .split("\n")
      .sort();
  const original = list();
  const logo = (
    await db.query(
      "SELECT file_id FROM organization_default.forgia_organization_photo WHERE id=1",
    )
  ).rows[0].file_id;
  const name = "organization-" + logo + ".enc";
  assert.ok(original.includes(name));
  const bytes = (file: string) =>
    integrationExec("forgia", ["cat", dir + "/" + file]);
  const active = bytes(name);
  const waiting = async (sql: string) =>
    (
      await db.query(
        `SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND application_name=$1 AND wait_event_type='Lock' AND query LIKE $2`,
        ["forgia:" + org, sql],
      )
    ).rows;
  const lock = () => gate.query("SELECT pg_advisory_lock(76371041)");
  const unlock = () => gate.query("SELECT pg_advisory_unlock_all()");
  try {
    await db.query(`CREATE FUNCTION organization_default.pause_logo_commit() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN PERFORM pg_advisory_xact_lock(76371041); RAISE EXCEPTION 'fixture rollback'; END $$;
     CREATE CONSTRAINT TRIGGER pause_logo_commit AFTER UPDATE ON organization_default.forgia_organization_photo
     DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION organization_default.pause_logo_commit()`);
    await lock();
    const failed = write().then(
      (r) => r.status(),
      () => -1,
    );
    await expect.poll(() => waiting("COMMIT%")).toHaveLength(1);
    const one = list();
    assert.equal(one.length, original.length + 1);
    // Queue a table lock behind COMMIT, then disconnect only the connection
    // attempting to verify the ambiguous write in this synthetic organization.
    await blocker.query("BEGIN");
    const pid = (await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0]
      .pid;
    const locked = blocker.query(
      "LOCK organization_default.forgia_organization_photo IN ACCESS EXCLUSIVE MODE",
    );
    await expect
      .poll(
        async () =>
          (
            await db.query(
              "SELECT 1 FROM pg_locks WHERE pid=$1 AND NOT granted",
              [pid],
            )
          ).rowCount,
      )
      .toBe(1);
    await unlock();
    await locked;
    const verify = () =>
      waiting("SELECT file_id FROM forgia_organization_photo%FOR SHARE%");
    await expect.poll(verify).toHaveLength(1);
    assert.equal(
      (
        await db.query("SELECT pg_terminate_backend($1) AS terminated", [
          (await verify())[0].pid,
        ])
      ).rows[0].terminated,
      true,
    );
    await blocker.query("ROLLBACK");
    assert.equal(await failed, 500);
    assert.deepEqual(list(), one);
    assert.deepEqual(bytes(name), active);

    await lock();
    const interrupted = write().then(
      (r) => r.status(),
      () => -1,
    );
    await expect.poll(() => waiting("COMMIT%")).toHaveLength(1);
    const two = list();
    assert.equal(two.length, one.length + 1);
    integrationFault("restart");
    await unlock();
    assert.equal(await interrupted, -1);
    await expect.poll(() => waiting("COMMIT%")).toHaveLength(0);
    assert.deepEqual(list(), two);
    assert.deepEqual(bytes(name), active);
    const temp = ".tmp-" + randomUUID();
    const unrelated = "organization-private.enc";
    integrationExec("forgia", [
      "touch",
      dir + "/" + temp,
      dir + "/" + unrelated,
    ]);
    await db.query(
      "UPDATE public.forgia_housekeeping SET due_at=now(),revision=revision+1 WHERE organization_id=$1",
      [org],
    );
    await db.query(
      "UPDATE public.forgia_periodic SET next_run=now() WHERE task='housekeeping'",
    );
    await expect
      .poll(list, { timeout: 45000, intervals: [500, 1500, 3000] })
      .toEqual([...original, unrelated].sort());
    for (const kind of ["clients", "projects"]) {
      const ids = (
        await db.query(
          `SELECT file_id FROM organization_default.forgia_${kind.slice(0, -1)}_photo WHERE stored_on_disk`,
        )
      ).rows
        .map((r) => r.file_id + ".enc")
        .sort();
      assert.ok(ids.length);
      assert.deepEqual(
        integrationExec("forgia", ["ls", "-A1", dir + "/" + kind])
          .toString()
          .trim()
          .split("\n")
          .sort(),
        ids,
      );
    }
    assert.deepEqual(bytes(name), active);
    integrationExec("forgia", ["unlink", dir + "/" + unrelated]);
  } finally {
    await unlock().finally(() => gate.release());
    await blocker.query("ROLLBACK").finally(() => blocker.release());
    await db.query(
      "DROP TRIGGER IF EXISTS pause_logo_commit ON organization_default.forgia_organization_photo; DROP FUNCTION IF EXISTS organization_default.pause_logo_commit()",
    );
  }
}

export async function verifyResourceCrash(
  db: pg.Pool,
  org: string,
  kind: "projects" | "clients",
  id: string,
  api: import("@playwright/test").APIRequestContext,
  first: Buffer,
  next: Buffer,
) {
  const table =
    kind === "clients" ? "forgia_client_photo" : "forgia_project_photo";
  const resource = "/api/" + kind + "/" + id;
  const photo = resource + "/photo";
  const revision = async () =>
    (await (await api.get(resource)).json()).revision;
  const put = (revision: number, data: Buffer) =>
    api.put(photo + "?revision=" + revision, {
      headers: {
        Origin: process.env.FORGIA_TEST_URL!,
        "content-type": "image/png",
      },
      data,
    });
  assert.equal((await put(await revision(), first)).status(), 200);
  const previous = await (await api.get(photo)).body();
  const current = await revision();
  const gate = await db.connect();
  try {
    await gate.query("SELECT pg_advisory_lock(76371041)");
    await db.query(`CREATE FUNCTION organization_default.abort_resource_commit() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN PERFORM pg_advisory_xact_lock(76371041); RAISE EXCEPTION 'fixture rollback'; END $$;
     CREATE CONSTRAINT TRIGGER abort_resource_commit AFTER UPDATE ON organization_default.${table}
     DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION organization_default.abort_resource_commit()`);
    const request = put(current, next).then(
      (r) => r.status(),
      () => -1,
    );
    await expect
      .poll(
        async () =>
          (
            await db.query(
              "SELECT 1 FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock' AND query LIKE 'COMMIT%'",
              ["forgia:" + org],
            )
          ).rowCount,
      )
      .toBe(1);
    integrationFault("restart");
    await gate.query("SELECT pg_advisory_unlock_all()");
    assert.equal(await request, -1);
  } finally {
    await gate
      .query("SELECT pg_advisory_unlock_all()")
      .finally(() => gate.release());
    await db.query(
      `DROP TRIGGER IF EXISTS abort_resource_commit ON organization_default.${table}; DROP FUNCTION IF EXISTS organization_default.abort_resource_commit()`,
    );
  }
  await expect
    .poll(
      async () => (await api.get("/api/health").catch(() => null))?.status(),
      { timeout: 20000 },
    )
    .toBe(200);
  assert.equal(await revision(), current);
  assert.deepEqual(
    await (await api.get(photo)).body(),
    previous,
    "An interrupted replacement must preserve the committed logo",
  );
  const results = await Promise.all([put(current, next), put(current, first)]);
  assert.deepEqual(results.map((r) => r.status()).sort(), [200, 409]);
  assert.equal(await revision(), current + 1);
  const result = await (await api.get(photo)).body();
  assert.equal(previous.equals(result), results[1]!.ok());
}
