import assert from "node:assert/strict";
import type pg from "pg";
import { prepareRepositories } from "../../../server/domains/implementations/preparation";
import type { PreparationExecutor } from "../../../server/domains/implementations/preparation-executor";
import { reclaimPreparations } from "../../../server/domains/implementations/preparation-cleanup";
import { LeaseInterrupted } from "../../../server/domains/implementations/lease";
import {
  claimNextFairJob,
  recoverExpiredLeases,
} from "../../../server/domains/implementations/scheduler";

// Drop the acknowledgement only after PostgreSQL committed the selection.
// The original pool and its client remain untouched for the replay.
function loseAcceptanceAck(pool: pg.Pool) {
  return new Proxy(pool, {
    get(target, key) {
      if (key !== "connect") return Reflect.get(target, key);
      return async () => {
        const client = await target.connect();
        let selecting = false;
        return new Proxy(client, {
          get(connection, property) {
            if (property === "release")
              return connection.release.bind(connection);
            if (property !== "query") return Reflect.get(connection, property);
            return async (sql: string, params?: unknown[]) => {
              const result = await connection.query(sql, params);
              if (sql.includes("DELETE FROM forgia_preparation_cleanup"))
                selecting = true;
              if (sql === "COMMIT" && selecting) throw Error("ack-lost");
              return result;
            };
          },
        });
      };
    },
  });
}

// Hold a receipt outside PostgreSQL while the lease changes hands. This
// executor deliberately has no filesystem, Git URL, credentials or code.
export async function verifyPreparationRecovery(
  db: pg.Pool,
  id: string,
  repositoryId: string,
) {
  await db.query(
    "UPDATE forgia_implementation SET current_phase='prepare', ai_exclusion_policy=$2 WHERE id=$1",
    [
      id,
      JSON.stringify({
        version: 1,
        repositories: [{ id: repositoryId, rules: ["old.txt"] }],
      }),
    ],
  );
  await db.query(
    "UPDATE forgia_implementation_repo SET base_commit=NULL WHERE implementation_id=$1",
    [id],
  );
  async function begin() {
    const job = await claimNextFairJob();
    assert.equal(job?.implementation_id, id);
    await db.query(
      "UPDATE forgia_implementation SET state='running' WHERE id=$1",
      [id],
    );
    return { ...job!, signal: new AbortController().signal };
  }
  const first = await begin();
  const waiting = Promise.withResolvers<void>();
  const late = Promise.withResolvers<void>();
  const allocated: string[] = [];
  const executor: PreparationExecutor = {
    async reserve(resource) {
      allocated.push(resource.resourceId);
    },
    async clone(request) {
      if (request.resourceId === allocated[0]) {
        waiting.resolve();
        await late.promise;
      }
      return {
        baseCommit:
          request.resourceId === allocated[0] ? "a".repeat(40) : "b".repeat(40),
        revision: 0,
        rules: ["new.txt"],
      };
    },
    async discard() {
      assert.fail("cannot discard an active or selected resource");
    },
  };
  const old = prepareRepositories(db, first, executor);
  await Promise.race([waiting.promise, old]);
  await reclaimPreparations(
    db,
    first.organization_id,
    undefined,
    executor.discard,
  );
  await db.query(
    "UPDATE public.forgia_implementation_job SET lease_expires_at=now()-interval '1 second' WHERE id=$1",
    [first.id],
  );
  await recoverExpiredLeases();
  await db.query(
    "UPDATE public.forgia_implementation_job SET retry_after=NULL WHERE id=$1",
    [first.id],
  );
  const second = await begin();
  assert.notEqual(first.lease_token, second.lease_token);
  // Abort the very last write. Neither repository nor resource receipt
  // may have been promoted when the transaction rolls back.
  await db.query(
    `ALTER TABLE forgia_implementation_checkpoint ADD CONSTRAINT fixture_prepare_error CHECK (phase<>'prepare') NOT VALID`,
  );
  try {
    await assert.rejects(prepareRepositories(db, second, executor), {
      code: "23514",
    });
  } finally {
    await db.query(
      "ALTER TABLE forgia_implementation_checkpoint DROP CONSTRAINT fixture_prepare_error",
    );
  }
  const snapshot = async () =>
    (
      await db.query(
        `SELECT i.current_phase,r.base_commit,r.workspace_resource,
     (SELECT count(*)::int FROM forgia_implementation_checkpoint WHERE implementation_id=i.id) AS checkpoints,
     i.ai_exclusion_policy->'repositories'->0->'rules' AS rules
     FROM forgia_implementation i JOIN forgia_implementation_repo r ON r.implementation_id=i.id WHERE i.id=$1`,
        [id],
      )
    ).rows[0];
  assert.deepEqual(await snapshot(), {
    current_phase: "prepare",
    base_commit: null,
    workspace_resource: null,
    checkpoints: 0,
    rules: ["old.txt"],
  });
  // A transient cleanup failure remains durable past retirement.
  await db.query(
    "UPDATE forgia_preparation_cleanup SET next_attempt_at=now()+interval '1 hour' WHERE job_id=$1",
    [first.id],
  );
  await db.query(
    "UPDATE public.forgia_implementation_job SET lease_expires_at=now()-interval '1 second' WHERE id=$1",
    [first.id],
  );
  await recoverExpiredLeases();
  const due = () =>
    db.query(
      "UPDATE forgia_preparation_cleanup SET next_attempt_at=now() WHERE job_id=$1",
      [first.id],
    );
  assert.equal((await due()).rowCount, 1);
  await reclaimPreparations(db, first.organization_id, undefined, async () => {
    throw Error("storage unavailable");
  });
  assert.equal((await due()).rowCount, 1);
  await db.query(
    "UPDATE public.forgia_implementation_job SET retry_after=NULL WHERE id=$1",
    [first.id],
  );
  const successor = await begin();
  await assert.rejects(
    prepareRepositories(loseAcceptanceAck(db), successor, executor),
    /ack-lost/,
  );
  const acknowledged = await snapshot();
  await assert.rejects(
    prepareRepositories(db, successor, executor),
    LeaseInterrupted,
  );
  assert.deepEqual(await snapshot(), acknowledged);
  late.resolve();
  await assert.rejects(old, LeaseInterrupted);
  const discarded: string[] = [];
  await reclaimPreparations(db, first.organization_id, undefined, async (r) => {
    discarded.push(r.resourceId);
  });
  assert.deepEqual(discarded, [allocated[1]]);
  assert.equal(new Set(allocated).size, 3);
  assert.equal((await due()).rowCount, 0);
  const selected = await snapshot();
  assert.equal(selected.workspace_resource, allocated[2]);
  assert.equal(selected.checkpoints, 1);
  assert.equal(selected.base_commit, "b".repeat(40));
  assert.equal(selected.current_phase, "supervisor");
  assert.ok(
    selected.rules.includes("old.txt") && selected.rules.includes("new.txt"),
  );
  await db.query(
    "UPDATE public.forgia_implementation_job SET state='completed',lease_token=NULL,lease_expires_at=NULL WHERE id=$1",
    [first.id],
  );
  await db.query(
    "UPDATE forgia_implementation SET state='paused' WHERE id=$1",
    [id],
  );
}
