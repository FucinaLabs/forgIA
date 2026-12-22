import type pg from "pg";
import { decryptValue } from "../../lib/encryption";

export function runnerEvents(
  pool: pg.Pool,
  org: string,
  implementation: string,
  owner: string,
  from?: string,
) {
  let cursor = from && /^\d{1,18}$/.test(from) ? from : "0";
  return async () => {
    const result = await pool.query(
      `SELECT v.sequence,v.payload_encrypted AS payload,v.exchange_id,v.position
 FROM public.forgia_runner_event v JOIN public.forgia_runner_exchange x ON v.exchange_id=x.id AND v.organization_id=x.organization_id
 JOIN public.forgia_implementation_job j ON j.id=x.job_id AND j.organization_id=x.organization_id
 WHERE v.organization_id=$1 AND j.implementation_id=$2 AND j.owner_id=$3 AND v.sequence>$4
 ORDER BY v.sequence LIMIT 32`,
      [org, implementation, owner, cursor],
    );
    return result.rows.map((row) => {
      cursor = String(row.sequence);
      return {
        cursor,
        payload: JSON.parse(
          decryptValue(
            row.payload,
            "runner-event",
            org + ":" + row.exchange_id + ":" + row.position,
          ),
        ),
      };
    });
  };
}
