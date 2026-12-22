import { timing } from "../runners/config";
import type pg from "pg";
import {
  assertExecutionAccess,
  lockExecutionAccess,
  type ExecutionAccess,
} from "./execution-access";
import { getSchedulerDatabase, transaction } from "../../lib/database";
import type { StoredImplementationRow } from "./store";

export interface JobLease {
  id: string;
  organization_id: string;
  project_id: string;
  implementation_id: string;
  owner_id: string;
  lease_token: string;
  runner_id?: string;
  signal?: AbortSignal;
  access?: ExecutionAccess;
}

export const leaseSeconds = timing.lease;

export class LeaseInterrupted extends Error {
  constructor(
    readonly reason:
      | "lease-lost"
      | "lease-expired"
      | "cancelled"
      | "runtime-timeout"
      | "database-unavailable",
  ) {
    super(reason);
  }
}

type Completion = { state: "completed" | "failed"; code?: string };
type Options = { initial?: boolean; finish?: Completion };

function scope(job: JobLease) {
  return [
    job.id,
    job.lease_token,
    job.organization_id,
    job.project_id,
    job.implementation_id,
    job.owner_id,
    job.runner_id ?? null,
  ];
}

const owned = `id=$1 AND lease_token=$2 AND organization_id=$3 AND project_id=$4
 AND implementation_id=$5 AND owner_id=$6 AND runner_id IS NOT DISTINCT FROM $7::uuid AND state='running'`;

async function lockJob(db: pg.PoolClient, job: JobLease) {
  const locked = await db.query(
    `SELECT cancel_requested FROM public.forgia_implementation_job WHERE ${owned} FOR UPDATE`,
    scope(job),
  );
  if (!locked.rowCount) throw new LeaseInterrupted("lease-lost");
  if (locked.rows[0].cancel_requested) throw new LeaseInterrupted("cancelled");
}

// Sample the database clock *after* waiting for the lock. A lease that expired
// during a lock wait cannot be revived by the old transaction's timestamp.
async function assertLive(
  db: pg.PoolClient,
  job: JobLease,
  allowTimeout = false,
) {
  const row = (
    await db.query<{ live: boolean; timely: boolean }>(
      `SELECT lease_expires_at>clock_timestamp() AS live, deadline_at>clock_timestamp() AS timely
 FROM public.forgia_implementation_job WHERE ${owned} AND NOT cancel_requested`,
      scope(job),
    )
  ).rows[0];
  if (!row) throw new LeaseInterrupted("lease-lost");
  if (!row.live) throw new LeaseInterrupted("lease-expired");
  if (!allowTimeout && !row.timely)
    throw new LeaseInterrupted("runtime-timeout");
}

// Match the lock order of user commands and recovery. No provider, Git or
// network operation belongs in this callback.
export async function withJobLease<T>(
  pool: pg.Pool,
  job: JobLease,
  work: (db: pg.PoolClient, row: StoredImplementationRow) => Promise<T>,
  options: Options = {},
): Promise<T> {
  const timeout = options.finish?.code === "runtime-timeout";
  return transaction(async (db) => {
    job.signal?.throwIfAborted();
    if (job.access) await lockExecutionAccess(db);
    const row = (
      await db.query<StoredImplementationRow>(
        "SELECT * FROM forgia_implementation WHERE id=$1 AND project_id=$2 AND owner_id=$3 FOR UPDATE",
        [job.implementation_id, job.project_id, job.owner_id],
      )
    ).rows[0];
    await lockJob(db, job);
    if (
      !row ||
      (row.workspace_runner_id && row.workspace_runner_id !== job.runner_id) ||
      row.state !== (options.initial ? "queued" : "running")
    )
      throw new LeaseInterrupted("lease-lost");
    await assertLive(db, job, timeout);
    job.signal?.throwIfAborted();
    if (job.access) await assertExecutionAccess(db, job, job.access);
    const result = await work(db, row);
    job.signal?.throwIfAborted();
    await assertLive(db, job, timeout);
    if (options.finish) {
      const updated = await db.query(
        `UPDATE public.forgia_implementation_job
    SET state=$8,error_code=$9,lease_token=NULL,lease_expires_at=NULL,
        finished_at=clock_timestamp(),updated_at=clock_timestamp()
    WHERE ${owned} AND NOT cancel_requested AND lease_expires_at>clock_timestamp()
      AND (deadline_at>clock_timestamp() OR $9='runtime-timeout')`,
        [...scope(job), options.finish.state, options.finish.code ?? null],
      );
      if (!updated.rowCount) throw new LeaseInterrupted("lease-lost");
    }
    job.signal?.throwIfAborted();
    return result;
  }, pool);
}

export async function renewLease(job: JobLease, signal: AbortSignal) {
  await transaction(async (db) => {
    await db.query("SET LOCAL statement_timeout = '5s'");
    if (job.access) {
      await lockExecutionAccess(db);
      await assertExecutionAccess(db, job, job.access);
    }
    await lockJob(db, job);
    signal.throwIfAborted();
    await assertLive(db, job);
    const result = await db.query(
      `UPDATE public.forgia_implementation_job
     SET heartbeat_at=clock_timestamp(),lease_expires_at=clock_timestamp()+make_interval(secs=>$8),updated_at=clock_timestamp()
     WHERE ${owned} AND NOT cancel_requested AND lease_expires_at>clock_timestamp() AND deadline_at>clock_timestamp()`,
      [...scope(job), leaseSeconds],
    );
    if (!result.rowCount) throw new LeaseInterrupted("lease-expired");
    signal.throwIfAborted();
  }, job.access?.pool ?? getSchedulerDatabase());
}

// cancelImplementation already committed the user-visible state with its
// cancel request. Acknowledge only that exact attempt.
export async function acknowledgeCancellation(job: JobLease) {
  await getSchedulerDatabase().query(
    `UPDATE public.forgia_implementation_job
 SET state='cancelled',error_code='cancelled',lease_token=NULL,lease_expires_at=NULL,
 finished_at=clock_timestamp(),updated_at=clock_timestamp()
 WHERE ${owned} AND cancel_requested AND lease_expires_at>clock_timestamp()`,
    scope(job),
  );
}
