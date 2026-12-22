import type pg from "pg";
import {
  getRootDatabase,
  getSchedulerDatabase,
  getSchedulerOrganization,
  transaction,
} from "../../lib/database";
import { decryptValue, encryptValue } from "../../lib/encryption";
import { digest } from "../../lib/security";
import {
  withJobLease,
  type JobLease,
  LeaseInterrupted,
} from "../implementations/lease";
import { AccessRevoked } from "../implementations/execution-access";
import type { NodeCommand } from "../../../shared/schemas/runner";
import { protocolVersion } from "../../../shared/schemas/runner";
import { ProtocolError } from "./authority";
import { timing } from "./config";
import type { Peer } from "./registry";

type Message = Extract<NodeCommand, { exchangeId: string }>;
type Target = JobLease & {
  schema_name: string;
  database_key: string;
  provider: string | null;
  exchange: string;
  attempts: number;
};
type Mail = {
  cursor: number;
  request: Buffer;
  accepted_at: Date | null;
  finished_at: Date | null;
  receipt_hash: string | null;
  remaining: number;
};

export async function heartbeat(
  peer: Peer,
  command: Extract<NodeCommand, { action: "heartbeat" }>,
) {
  const { implementation, interview } = command.capacity;
  return transaction(async (db) => {
    const node = (
      await db.query(
        `UPDATE public.forgia_runner SET last_seen=clock_timestamp(),version=$2,implementation=$3,interview=$4,available=$5,invite_hash=NULL
 WHERE fingerprint=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp() RETURNING draining`,
        [
          peer.fingerprint,
          protocolVersion,
          implementation,
          interview,
          command.available,
        ],
      )
    ).rows[0];
    if (!node) throw new ProtocolError();
    await db.query(
      `UPDATE public.forgia_runner_binding SET live_until=least(r.expires_at,clock_timestamp()+$2*interval '1 millisecond')
 FROM public.forgia_runner r WHERE r.id=$1 AND runner_id=r.id AND enabled`,
      [peer.id, timing.renewMs * 2 + timing.marginMs],
    );
    return { draining: node.draining, renewMs: timing.renewMs };
  }, getRootDatabase());
}

async function find(peer: Peer, id: string | null, active: string[]) {
  return (
    await getSchedulerDatabase().query<Target>(
      `
 SELECT j.id,j.lease_token,j.runner_id,j.attempts,j.organization_id,j.project_id,j.implementation_id,j.owner_id,
 e.id AS exchange,e.provider,s.schema_name,s.database_key FROM public.forgia_runner_exchange e
 JOIN public.forgia_implementation_job j ON j.id=e.job_id AND j.organization_id=e.organization_id AND j.runner_id=e.runner_id AND j.attempts=e.attempt
 JOIN public.forgia_serving_organization s ON s.id=j.organization_id
 WHERE e.runner_id=$1 AND j.state='running' AND NOT j.cancel_requested AND j.lease_expires_at>clock_timestamp()
 AND (($2::uuid IS NULL AND e.finished_at IS NULL AND NOT(e.id=ANY($3::uuid[]))) OR e.id=$2)
 ORDER BY e.created_at LIMIT 1`,
      [peer.id, id, active],
    )
  ).rows[0];
}

function locked<T>(
  job: Target,
  peer: Peer,
  work: (db: pg.PoolClient, row: Mail) => Promise<T>,
) {
  const pool = getSchedulerOrganization(
    job.organization_id,
    job.schema_name,
    job.database_key,
  );
  const access = {
    pool,
    provider: job.provider ?? undefined,
    managed: true,
    rules: async () => [],
  };
  return withJobLease(pool, { ...job, access }, async (db) => {
    const row = (
      await db.query<Mail>(
        `SELECT e.cursor,e.request_encrypted AS request,e.accepted_at,e.finished_at,e.receipt_hash,
 floor(extract(epoch FROM least(j.lease_expires_at,j.deadline_at)-clock_timestamp())*1000)::int AS remaining
 FROM public.forgia_runner_exchange e JOIN public.forgia_implementation_job j ON j.id=e.job_id
 WHERE e.id=$1 AND e.runner_id=$2 AND e.attempt=j.attempts FOR UPDATE OF e`,
        [job.exchange, peer.id],
      )
    ).rows[0];
    if (!row || row.remaining <= timing.marginMs) throw new ProtocolError(409);
    return work(db, row);
  }).catch((error) => {
    if (error instanceof LeaseInterrupted || error instanceof AccessRevoked)
      throw new ProtocolError(409);
    throw error;
  });
}
function windowOf(row: Mail) {
  return {
    remainingMs: row.remaining,
    renewMs: timing.renewMs,
    marginMs: timing.marginMs,
    cursor: row.cursor,
  };
}
export async function pull(peer: Peer, active: string[]) {
  const job = await find(peer, null, active);
  if (!job) return null;
  return locked(job, peer, async (_db, row) => {
    if (row.finished_at) return null;
    const request = JSON.parse(
      decryptValue(
        row.request,
        "runner-request",
        job.organization_id + ":" + job.exchange,
      ),
    );
    return {
      ...request,
      ...windowOf(row),
      exchangeId: job.exchange,
      jobId: job.id,
      attempt: job.attempts,
      runnerId: peer.id,
      kind: "implementation",
      organizationId: job.organization_id,
      projectId: job.project_id,
      implementationId: job.implementation_id,
    };
  });
}

async function append(
  db: pg.PoolClient,
  job: Target,
  row: Mail,
  command: Extract<Message, { action: "event" }>,
) {
  const json = JSON.stringify(command.event);
  if (command.position <= row.cursor) {
    const prior = await db.query(
      "SELECT digest FROM public.forgia_runner_event WHERE exchange_id=$1 AND position=$2",
      [job.exchange, command.position],
    );
    if (prior.rows[0]?.digest !== digest(json)) throw new ProtocolError(409);
    return;
  }
  if (command.position !== row.cursor + 1) throw new ProtocolError(409);
  await db.query(
    "INSERT INTO public.forgia_runner_event(organization_id,exchange_id,position,payload_encrypted,digest) VALUES($1,$2,$3,$4,$5)",
    [
      job.organization_id,
      job.exchange,
      command.position,
      encryptValue(
        json,
        "runner-event",
        job.organization_id + ":" + job.exchange + ":" + command.position,
      ),
      digest(json),
    ],
  );
  await db.query(
    "UPDATE public.forgia_runner_exchange SET cursor=$2 WHERE id=$1",
    [job.exchange, command.position],
  );
  row.cursor = command.position;
}

export async function respond(peer: Peer, command: Message) {
  const id = command.exchangeId;
  const hash = digest(JSON.stringify(command));
  if (command.action === "complete") {
    // An old acknowledgement carries no renewed authority, even after the job closes.
    const prior = (
      await getSchedulerDatabase().query(
        "SELECT receipt_hash FROM public.forgia_runner_exchange WHERE id=$1 AND runner_id=$2",
        [id, peer.id],
      )
    ).rows[0];
    if (prior?.receipt_hash === hash) return { accepted: true };
  }
  const job = await find(peer, id, []);
  if (!job) throw new ProtocolError(409);
  return locked(job, peer, async (db, row) => {
    if (row.finished_at) {
      if (row.receipt_hash === hash) return { accepted: true };
      throw new ProtocolError(409);
    }
    if (command.action !== "accept" && !row.accepted_at)
      throw new ProtocolError(409);
    if (command.action === "complete") {
      if (row.cursor !== command.position) throw new ProtocolError(409);
      const response = encryptValue(
        JSON.stringify(command.result),
        "runner-response",
        job.organization_id + ":" + id,
      );
      await db.query(
        "UPDATE public.forgia_runner_exchange SET request_encrypted=NULL,response_encrypted=$2,receipt_hash=$3,finished_at=clock_timestamp() WHERE id=$1",
        [id, response, hash],
      );
      return { accepted: true };
    }
    if (command.action === "event") await append(db, job, row, command);
    else
      await db.query(
        "UPDATE public.forgia_runner_exchange SET accepted_at=coalesce(accepted_at,clock_timestamp()),renewed_at=clock_timestamp() WHERE id=$1",
        [id],
      );
    return windowOf(row);
  });
}
