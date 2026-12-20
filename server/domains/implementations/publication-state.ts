import type { PoolClient } from "pg";

// Caller holds the implementation lock and has resolved any pending push.
export async function settlePublication(
  db: PoolClient,
  implementationId: string,
  projectId: string,
  lastPushError: string | null,
) {
  const repos = (
    await db.query<{ push_state: string; pushed_commit: string | null }>(
      "SELECT push_state,pushed_commit FROM forgia_implementation_repo WHERE implementation_id = $1",
      [implementationId],
    )
  ).rows;
  const allPushed =
    repos.length > 0 &&
    repos.every((repo) => repo.push_state === "pushed" && repo.pushed_commit);
  const nextState = allPushed ? "pushed" : "ready_for_review";
  const updated = (
    await db.query<{ workspace_retention_days: number }>(
      `UPDATE forgia_implementation
           SET pending_push=NULL, state = $2,
               current_phase = $3,
               last_error_code = $4,
               latest_review = CASE WHEN $4='review-invalid' THEN NULL ELSE latest_review END,
               workspace_status = CASE
                 WHEN $2 = 'pushed' AND workspace_retention_days = 0 THEN 'pending_cleanup'
                 ELSE workspace_status
               END,
               workspace_expire_at = CASE
                 WHEN $2 = 'pushed' AND workspace_retention_days = 0 THEN now()
                 WHEN $2 = 'pushed' AND workspace_retention_days > 0 THEN now() + make_interval(days => workspace_retention_days)
                 ELSE workspace_expire_at
               END,
               artifacts_expire_at = CASE
                 WHEN $2 = 'pushed' AND artifact_retention_pushed_days > 0 THEN now() + make_interval(days => artifact_retention_pushed_days)
                 WHEN $2 = 'pushed' THEN NULL
                 ELSE artifacts_expire_at
               END,
               revision = revision + 1,
               updated_at = now()
           WHERE id = $1
           RETURNING workspace_retention_days`,
      [
        implementationId,
        nextState,
        allPushed ? "done" : "awaiting_user",
        allPushed ? null : lastPushError,
      ],
    )
  ).rows[0]!;
  if (allPushed && updated.workspace_retention_days === 0) {
    await db.query(
      `INSERT INTO forgia_implementation_cleanup
               (implementation_id, project_id, clean_workspace, clean_session, clean_artifacts, requested_at, next_attempt_at)
             VALUES ($1, $2, true, false, false, now(), now())
             ON CONFLICT (implementation_id) DO UPDATE SET
               clean_workspace = true, next_attempt_at = now()`,
      [implementationId, projectId],
    );
  }
  return allPushed;
}
