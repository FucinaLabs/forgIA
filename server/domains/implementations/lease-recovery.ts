import { reclaimPreparations } from "./preparation-cleanup";
import { randomUUID } from "node:crypto";
import {
  getSchedulerOrganization,
  getSchedulerDatabase,
  transaction,
} from "../../lib/database";
import { appendImplementationMessage } from "./store";
import { emitImplementationEvent } from "./events";
import type { JobLease } from "./lease";

interface ExpiredJob extends JobLease {
  schema_name: string;
  database_key: string;
}

async function recoverAttempt(job: ExpiredJob) {
  const pool = getSchedulerOrganization(
    job.organization_id,
    job.schema_name,
    job.database_key,
  );
  const result = await transaction(async (db) => {
    const row = (
      await db.query<{ state: string; cycle_count: number }>(
        "SELECT state,cycle_count FROM forgia_implementation WHERE id=$1 AND project_id=$2 AND owner_id=$3 FOR UPDATE",
        [job.implementation_id, job.project_id, job.owner_id],
      )
    ).rows[0];
    const expired = (
      await db.query<{
        cancel_requested: boolean;
        retry: boolean;
        timed_out: boolean;
      }>(
        `
     SELECT cancel_requested, attempts<max_attempts AS retry,deadline_at<=clock_timestamp() AS timed_out
     FROM public.forgia_implementation_job WHERE id=$1 AND lease_token IS NOT DISTINCT FROM $2
     AND organization_id=$3 AND project_id=$4 AND implementation_id=$5 AND owner_id=$6
     AND state='running' AND lease_expires_at<=clock_timestamp() FOR UPDATE SKIP LOCKED`,
        [
          job.id,
          job.lease_token,
          job.organization_id,
          job.project_id,
          job.implementation_id,
          job.owner_id,
        ],
      )
    ).rows[0];
    if (!expired) return;
    const active = row && (row.state === "queued" || row.state === "running");
    const cancelled = expired.cancel_requested || row?.state === "cancelled";
    const retry = active && !cancelled && expired.retry && !expired.timed_out;
    const state = cancelled ? "cancelled" : retry ? "queued" : "failed";
    const code = cancelled
      ? "cancelled"
      : retry
        ? null
        : expired.timed_out
          ? "runtime-timeout"
          : "worker-failed";
    await db.query(
      `UPDATE public.forgia_implementation_job SET state=$2, worker_id=NULL,
    lease_token=NULL,lease_expires_at=NULL,error_code=$3,
    retry_after=CASE WHEN $2='queued' THEN clock_timestamp()+interval '5 seconds' END,
    finished_at=CASE WHEN $2<>'queued' THEN clock_timestamp() END,updated_at=clock_timestamp()
    WHERE id=$1`,
      [job.id, state, code],
    );
    await db.query(
      "UPDATE public.forgia_runner_exchange SET request_encrypted=NULL,response_encrypted=NULL,finished_at=clock_timestamp() WHERE job_id=$1 AND finished_at IS NULL",
      [job.id],
    );
    if (!active) return;
    const next = code === "runtime-timeout" ? "paused" : state;
    await db.query(
      `UPDATE forgia_implementation
    SET state=$2, last_error_code=$3,
        prepared_repositories=CASE WHEN current_phase='prepare' THEN 0 ELSE prepared_repositories END,
        current_phase=CASE WHEN $2='failed' AND current_phase<>'prepare' THEN 'awaiting_user' ELSE current_phase END,
        workspace_expire_at=NULL,artifacts_expire_at=CASE
          WHEN $2 IN ('failed','cancelled') AND artifact_retention_unpushed_days>0
          THEN now()+make_interval(days=>artifact_retention_unpushed_days) END,
        revision=revision+1,updated_at=clock_timestamp() WHERE id=$1`,
      [job.implementation_id, next, code],
    );
    if (!retry)
      await appendImplementationMessage(db, {
        id: randomUUID(),
        implementationId: job.implementation_id,
        role: "system",
        cycle: row.cycle_count,
        kind: "status",
        content: cancelled
          ? "Esecuzione annullata dopo scadenza del lease. Workspace e checkpoint sono conservati."
          : expired.timed_out
            ? "Tempo di esecuzione esaurito. Riprendi dall’ultimo checkpoint."
            : "Esecuzione interrotta dopo il numero massimo di tentativi (lease scaduto). Workspace e checkpoint sono conservati per la ripresa.",
      });
    return { state: next, code: code ?? undefined };
  }, pool);
  if (result)
    emitImplementationEvent(job.organization_id, job.implementation_id, {
      type: "state",
      ...result,
    });
  await reclaimPreparations(pool, job.organization_id, job.lease_token);
}

export async function recoverExpiredLeases() {
  const expired = await getSchedulerDatabase().query<ExpiredJob>(`
  SELECT j.id,j.lease_token,j.organization_id,j.project_id,j.implementation_id,j.owner_id,o.schema_name,o.database_key
  FROM public.forgia_implementation_job j JOIN public.forgia_serving_organization o ON o.id=j.organization_id
  WHERE j.state='running' AND j.lease_expires_at<=now()
  ORDER BY j.lease_expires_at,j.id LIMIT 64`);
  let failure: unknown;
  for (const job of expired.rows) {
    try {
      await recoverAttempt(job);
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
}
