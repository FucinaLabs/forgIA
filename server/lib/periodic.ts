import type pg from "pg";

// Use database time for the durable schedule. Session locks also cover file
// operations without holding an open database transaction across external I/O.
export async function runPeriodic(
  pool: pg.Pool,
  task: "recovery" | "cleanup" | "housekeeping",
  work: () => Promise<void>,
  force = false,
) {
  const client = await pool.connect();
  let locked = false;
  try {
    const key = {
      cleanup: 50481516,
      recovery: 50481517,
      housekeeping: 50481518,
    }[task];
    locked =
      (
        await client.query(
          "SELECT pg_try_advisory_lock($1) AS ok FROM public.forgia_periodic WHERE task=$2 AND ($3 OR next_run<=clock_timestamp())",
          [key, task, force],
        )
      ).rows[0]?.ok === true;
    if (!locked) return false;
    // Recheck after acquiring the lock under a fresh READ COMMITTED snapshot.
    if (
      !(
        await client.query(
          "SELECT 1 FROM public.forgia_periodic WHERE task=$1 AND ($2 OR next_run<=clock_timestamp())",
          [task, force],
        )
      ).rowCount
    )
      return false;
    await work();
    await client.query(
      "UPDATE public.forgia_periodic SET next_run=clock_timestamp()+make_interval(secs=>$2) WHERE task=$1",
      [task, task === "cleanup" ? 3600 : 60],
    );
    return true;
  } finally {
    client.release(locked);
  }
}

export async function recoveryTargets(db: pg.Pool) {
  return (
    await db.query<{ id: string; schema_name: string; database_key: string }>(`
    SELECT DISTINCT o.id,o.schema_name,o.database_key
    FROM public.forgia_recovery_due d
    JOIN public.forgia_serving_organization o ON o.id=d.organization_id
    WHERE d.due_at<now() AND (d.pushing OR NOT EXISTS(
      SELECT FROM public.forgia_implementation_job j WHERE j.organization_id=d.organization_id
      AND j.implementation_id=d.implementation_id AND j.state IN ('queued','running')))
    ORDER BY o.id`)
  ).rows;
}

export type WorkTarget = {
  id: string;
  schema_name: string;
  database_key: string;
  revision: string;
};
export async function dueOrganizations(db: pg.Pool) {
  return (
    await db.query<WorkTarget>(`
    SELECT o.id,o.schema_name,o.database_key,h.revision FROM public.forgia_housekeeping h
    JOIN public.forgia_serving_organization o ON o.id=h.organization_id
    WHERE h.due_at<=now() ORDER BY h.due_at,h.organization_id LIMIT 128`)
  ).rows;
}

// Compare the generation after processing. A concurrent write must remain due.
export async function finishWork(
  db: pg.Pool,
  org: WorkTarget,
  seconds: number,
) {
  await db.query(
    "UPDATE public.forgia_housekeeping SET due_at=now()+make_interval(secs=>$3) WHERE organization_id=$1 AND revision=$2",
    [org.id, org.revision, seconds],
  );
}

export async function schedulePolicyChange(db: pg.Pool, policy: string) {
  await db.query(
    `WITH changed AS (
    UPDATE public.forgia_periodic SET policy=$1 WHERE task='housekeeping' AND policy IS DISTINCT FROM $1 RETURNING task
  )
  INSERT INTO public.forgia_housekeeping AS h(organization_id)
    SELECT o.id FROM changed CROSS JOIN public.forgia_organization o WHERE o.database_key='local'
  ON CONFLICT(organization_id) DO UPDATE SET due_at=now(),revision=h.revision+1`,
    [policy],
  );
}
