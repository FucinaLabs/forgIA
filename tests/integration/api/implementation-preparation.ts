import { verifyCloneQueue } from "./implementation-clones";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type pg from "pg";
import type { APIRequestContext } from "@playwright/test";

// The first transaction and HTTPS ticket fetch must run without
// this lock. Change the grant just as the final transaction tries to take it.
export async function verifyImplementationPreparation(
  db: pg.Pool,
  admin: APIRequestContext,
  projectId: string,
  connectionId: string,
  repositoryId: string,
) {
  const target = randomUUID();
  const original = (
    await db.query("SELECT client_id FROM forgia_project WHERE id=$1", [
      projectId,
    ])
  ).rows[0].client_id;
  const actor = (await (await admin.get("/api/identity")).json()).user.id;
  await db.query(
    "INSERT INTO forgia_client(id,name) VALUES($1,'Implementation transfer fixture')",
    [target],
  );
  const client = await db.connect();
  try {
    for (const change of ["provider", "client", "ticket", "unchanged"]) {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(50481501)");
      const branchName = "forgia/prepare-" + change;
      const create = () =>
        admin.post(`/api/projects/${projectId}/implementations`, {
          data: {
            connectionId,
            repositoryIds: [repositoryId],
            ticketId: "1",
            branchName,
          },
        });
      const pending = create();
      const contender = change === "unchanged" ? create() : null;
      let blocked = false;
      for (let i = 0; i < 200; i++) {
        if (
          (
            await client.query(
              "SELECT 1 FROM pg_locks WHERE locktype='advisory' AND objid=50481501 AND NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))",
            )
          ).rowCount
        ) {
          blocked = true;
          break;
        }
        if (await Promise.race([pending.then(() => true), delay(50, false)]))
          break;
      }
      if (blocked) {
        if (change === "provider")
          await client.query(
            "UPDATE forgia_ai_connection SET connection_instance=gen_random_uuid() WHERE owner_id=$1 AND is_default",
            [actor],
          );
        if (change === "client")
          await client.query(
            "UPDATE forgia_project SET client_id=$1 WHERE id=$2",
            [target, projectId],
          );
        if (change === "ticket")
          await client.query(
            "UPDATE forgia_ticketing_connection SET revision=revision+1 WHERE id=$1",
            [connectionId],
          );
      }
      await client.query("COMMIT");
      const result = await pending;
      assert.ok(
        blocked,
        `preparation stopped before the final transaction (${result.status()})`,
      );
      if (change === "unchanged") {
        const results = [result, await contender!].sort(
          (a, b) => a.status() - b.status(),
        );
        assert.deepEqual(
          results.map((r) => r.status()),
          [200, 409],
        );
        assert.match(await results[1]!.text(), /branch .*ticket/);
        const row = await db.query(
          `SELECT i.execution_client_id, i.ai_exclusion_policy, j.owner_id
          FROM forgia_implementation i JOIN public.forgia_implementation_job j ON j.implementation_id=i.id
          WHERE i.project_id=$1 AND i.branch_name=$2`,
          [projectId, branchName],
        );
        assert.equal(row.rowCount, 1);
        assert.equal(row.rows[0].owner_id, actor);
        assert.equal(row.rows[0].execution_client_id, original);
        assert.ok(
          row.rows[0].ai_exclusion_policy.repositories[0].rules.includes(
            "fixture-sensitive/",
          ),
        );
        continue;
      }
      assert.equal(
        result.status(),
        409,
        `changed ${change} must invalidate preparation`,
      );
      assert.equal(
        (
          await db.query(
            "SELECT id FROM forgia_implementation WHERE project_id=$1 AND branch_name=$2",
            [projectId, branchName],
          )
        ).rowCount,
        0,
      );
      if (change === "client")
        await db.query("UPDATE forgia_project SET client_id=$1 WHERE id=$2", [
          original,
          projectId,
        ]);
    }
  } finally {
    await client.query("ROLLBACK").finally(() => client.release());
    await db.query(
      "UPDATE forgia_project SET client_id=$1 WHERE id=$2 AND client_id=$3",
      [original, projectId, target],
    );
    await db.query("DELETE FROM forgia_client WHERE id=$1", [target]);
  }
  await verifyCloneQueue(db, admin, projectId, connectionId, repositoryId);
}
