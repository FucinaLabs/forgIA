import { reclaimPreparations } from "./preparation-cleanup";
import { dueOrganizations, type WorkTarget } from "../../lib/periodic";
import type { PoolClient } from "pg";
import {
  getSchedulerOrganization,
  getSchedulerDatabase,
  transaction,
} from "../../lib/database";
import { localMaintenance } from "./local-workspace";
import { deleteEncryptedImplementationArtifacts } from "./artifact-storage";

const PROTECTED_ARTIFACT_STATES = [
  "queued",
  "running",
  "paused",
  "ready_for_review",
  "pushing",
  "uncertain",
];

// Workspaces are NEVER automatically deleted until explicit publication ('pushed')
// or explicit deletion (handled by DB trigger forgia_implementation_cleanup_on_delete).
const UNPUBLISHED_STATES = [
  ...PROTECTED_ARTIFACT_STATES,
  "failed",
  "cancelled",
];

async function processCleanupTask(
  orgId: string,
  db: PoolClient,
  id: string,
): Promise<void> {
  // Lock in the same order as resume/delete. Re-read the due task: an
  // earlier scan may refer to a cancelled task or another replica's retry.
  const current = (
    await db.query<{ state: string }>(
      "SELECT state FROM forgia_implementation WHERE id=$1 FOR UPDATE",
      [id],
    )
  ).rows[0];
  const task = (
    await db.query<{
      implementation_id: string;
      project_id: string;
      clean_workspace: boolean;
      clean_session: boolean;
      clean_artifacts: boolean;
    }>(
      "SELECT * FROM forgia_implementation_cleanup WHERE implementation_id=$1 AND (runner_id IS NULL OR runner_id=$2) AND next_attempt_at<=now() FOR UPDATE SKIP LOCKED",
      [id, localMaintenance.runnerId],
    )
  ).rows[0];
  if (!task) return;
  let cleanWorkspace = task.clean_workspace;
  if (current) {
    if (PROTECTED_ARTIFACT_STATES.includes(current.state)) {
      await db.query(
        "DELETE FROM forgia_implementation_cleanup WHERE implementation_id = $1",
        [task.implementation_id],
      );
      return;
    }
    if (UNPUBLISHED_STATES.includes(current.state)) {
      cleanWorkspace = false;
    }
  }

  let workspaceOk = !cleanWorkspace;
  let sessionOk = !task.clean_session;
  let artifactsOk = !task.clean_artifacts;
  const scope = {
    organizationId: orgId,
    projectId: task.project_id,
    implementationId: task.implementation_id,
  };
  let errorCode: string | null = null;
  try {
    if (cleanWorkspace) {
      await localMaintenance.remove(scope);
      workspaceOk = true;
    }
    if (task.clean_artifacts) {
      await deleteEncryptedImplementationArtifacts(
        orgId,
        task.implementation_id,
      );
      artifactsOk = true;
    }
    if (task.clean_session) {
      sessionOk = await localMaintenance.release(scope);
      if (!sessionOk) errorCode = "session-cleanup-pending";
    }
  } catch {
    errorCode = "cleanup-error";
  }

  // Older installations can still have pending tasks with live pointers.
  if (current && task.clean_artifacts && artifactsOk) {
    await db.query(
      `UPDATE forgia_implementation_repo
       SET has_diff_artifact=false,diff_artifact_id=NULL,
           diff_stats=diff_stats || '{"artifactExpired":true}'::jsonb
       WHERE implementation_id=$1 AND has_diff_artifact`,
      [id],
    );
  }
  if (cleanWorkspace && workspaceOk) {
    await db.query(
      `UPDATE forgia_implementation
       SET workspace_status = 'cleaned', workspace_expire_at = NULL
       WHERE id = $1 AND NOT (state = ANY($2::text[]))`,
      [task.implementation_id, UNPUBLISHED_STATES],
    );
  }
  if (workspaceOk && sessionOk && artifactsOk) {
    await db.query(
      "DELETE FROM forgia_implementation_cleanup WHERE implementation_id = $1",
      [task.implementation_id],
    );
    return;
  }
  await db.query(
    `UPDATE forgia_implementation_cleanup
     SET clean_workspace = $2,
         clean_session = $3,
         clean_artifacts = $4,
         attempts = attempts + 1,
         last_error = $5,
         next_attempt_at = now() + interval '1 hour'
     WHERE implementation_id = $1`,
    [task.implementation_id, !workspaceOk, !sessionOk, !artifactsOk, errorCode],
  );
}

async function cleanupOrganizationImplementations(org: {
  id: string;
  schema_name: string;
  database_key: string;
}): Promise<void> {
  const db = getSchedulerOrganization(
    org.id,
    org.schema_name,
    org.database_key,
  );
  await reclaimPreparations(db, org.id);
  // Mark expired workspaces ONLY for published implementations ('pushed').
  // Unpublished implementations (including paused, failed, cancelled) keep workspace
  // and checkpoints until explicit publication or deletion.
  await db.query(
    `UPDATE forgia_implementation
     SET workspace_status = 'pending_cleanup'
     WHERE workspace_status = 'active'
       AND NOT (state = ANY($1::text[]))
       AND workspace_expire_at IS NOT NULL
       AND workspace_expire_at <= now()`,
    [UNPUBLISHED_STATES],
  );
  await db.query(
    `INSERT INTO forgia_implementation_cleanup
       (implementation_id, project_id,runner_id, clean_workspace, clean_session, clean_artifacts, requested_at, next_attempt_at)
     SELECT id, project_id,workspace_runner_id, true, false, false, now(), now()
     FROM forgia_implementation
     WHERE workspace_status = 'pending_cleanup'
       AND NOT (state = ANY($1::text[]))
     ON CONFLICT (implementation_id) DO UPDATE SET clean_workspace = true`,
    [UNPUBLISHED_STATES],
  );
  // Retire pointers and enqueue deletion in the same commit, before any
  // unlink. Even a crash or a partial purge cannot expose a dangling diff.
  await db.query(
    `WITH expired AS (
       UPDATE forgia_implementation SET artifacts_expire_at=NULL
       WHERE artifacts_expire_at<=now() AND NOT (state = ANY($1::text[]))
       RETURNING id,project_id,workspace_runner_id
     ), retired AS (
       UPDATE forgia_implementation_repo r
       SET has_diff_artifact=false, diff_artifact_id=NULL,
           diff_stats=coalesce(r.diff_stats,'{}'::jsonb) || '{"artifactExpired":true}'::jsonb
       FROM expired WHERE r.implementation_id=expired.id AND r.has_diff_artifact
     )
     INSERT INTO forgia_implementation_cleanup
       (implementation_id,project_id,runner_id,clean_session,clean_artifacts)
     SELECT id,project_id,workspace_runner_id,true,true FROM expired
     ON CONFLICT (implementation_id) DO UPDATE SET clean_session=true,clean_artifacts=true`,
    [PROTECTED_ARTIFACT_STATES],
  );
  const tasks = (
    await db.query<{ implementation_id: string }>(
      `SELECT implementation_id FROM forgia_implementation_cleanup
       WHERE (runner_id IS NULL OR runner_id=$1) AND next_attempt_at<=now() ORDER BY next_attempt_at LIMIT 50`,
      [localMaintenance.runnerId],
    )
  ).rows;
  for (const task of tasks) {
    await transaction(
      (client) => processCleanupTask(org.id, client, task.implementation_id),
      db,
    );
  }
}

export async function cleanupImplementations(
  target?: WorkTarget,
): Promise<void> {
  const orgs = target
    ? [target]
    : await dueOrganizations(getSchedulerDatabase());
  for (const org of orgs) await cleanupOrganizationImplementations(org);
}
