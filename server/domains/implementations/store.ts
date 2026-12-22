import type {
  ActivityPage,
  ActivityList,
} from "../../../shared/schemas/pagination";
import type pg from "pg";
import { getConfig } from "../../lib/config";
import { getDatabase, transaction } from "../../lib/database";
import { fail } from "../../lib/security";
import {
  assertProjectCapability,
  assertProjectEditable,
  lockProjects,
  readProject,
} from "../projects/policy";
import type { AiSelection } from "../../../shared/schemas/ai";
import { interviewAi } from "../ai/service";
import { currentOrganizationId } from "../../lib/database";
import type {
  ImplementationActiveJob,
  ImplementationCheckpointRecord,
  ImplementationDetail,
  ImplementationEffectiveSettings,
  ImplementationMessageRecord,
  ImplementationRepoRecord,
  ImplementationRole,
  ImplementationSummary,
} from "../../../shared/schemas/implementations";
import {
  implementationRoleSchema,
  implementationLimits,
} from "../../../shared/schemas/implementations";
import type { InterviewExclusionPolicy } from "../../../shared/schemas/ai-exclusions";

export interface StoredImplementationRow {
  id: string;
  project_id: string;
  owner_id: string;
  owner_name?: string;
  connection_id: string | null;
  connection_revision: number;
  system_revision: number;
  external_ticket_id: string;
  ticket_snapshot: {
    id: string;
    title: string;
    description: string;
    status: string;
    url: string | null;
    key?: string;
    comments?: { author: string; body: string; createdAt?: string }[];
  };
  branch_name: string;
  state: ImplementationDetail["state"];
  revision: number;
  workspace_runner_id: string | null;
  prepared_repositories: number;
  current_phase: ImplementationDetail["currentPhase"];
  cycle_count: number;
  max_review_cycles: number;
  timeout_ms: number;
  workspace_retention_days: number;
  artifact_retention_pushed_days: number;
  artifact_retention_unpushed_days: number;
  default_provider: ImplementationDetail["defaultProvider"];
  default_model: string;
  role_models: ImplementationDetail["roleModels"];
  ai_exclusion_policy: InterviewExclusionPolicy;
  use_project_knowledge: boolean;
  use_organization_knowledge: boolean;
  latest_plan: string | null;
  latest_review: ImplementationDetail["latestReview"];
  latest_summary: string | null;
  usage: ImplementationDetail["usage"];
  pending_push: ImplementationDetail["pendingPush"];
  last_error_code: string | null;
  runtime_session_epoch: number;
  workspace_status: ImplementationDetail["workspaceStatus"];
  workspace_expire_at: Date | null;
  artifacts_expire_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface StoredImplementationRepoRow {
  id: string;
  implementation_id: string;
  repository_id: string | null;
  repository_name: string;
  repository_revision: number;
  base_branch: string;
  base_commit: string;
  head_commit: string | null;
  push_state: ImplementationRepoRecord["pushState"];
  pushed_branch: string | null;
  pushed_commit: string | null;
  pushed_at: Date | null;
  diff_stats: ImplementationRepoRecord["diffStats"];
  has_diff_artifact: boolean;
  workspace_generation: string | null;
  workspace_resource?: string | null;
  diff_artifact_id: string | null;
  last_error_code: string | null;
  has_saved_credential?: boolean;
  visibility?: "public" | "private" | null;
}

export async function authorizeProjectImplementationRead(
  db: pg.PoolClient,
  actor: string,
  projectId: string,
) {
  const project = await readProject(db, actor, projectId);
  assertProjectCapability(project, "project.update");
  return project;
}

export async function authorizeProjectImplementationWrite(
  db: pg.PoolClient,
  actor: string,
  projectId: string,
) {
  const project = await readProject(db, actor, projectId);
  assertProjectEditable(project);
  assertProjectCapability(project, "project.update");
  return project;
}

function assertImplementationOwner(
  row: Pick<StoredImplementationRow, "owner_id">,
  actor: string,
) {
  if (row.owner_id !== actor) {
    fail(
      403,
      "Solo l’autore può modificare o pubblicare questa implementazione.",
    );
  }
}

function assertImplementationRevision(actual: number, expected: number) {
  if (actual !== expected) {
    fail(409, "L’implementazione è cambiata. Ricarica prima di continuare.");
  }
}

// Serialize the check and write under the same lockProjects transaction.
// A deleted ticketing connection leaves a NULL link on existing implementations.
export async function assertBranchAvailable(
  db: pg.PoolClient,
  ticket: Pick<
    StoredImplementationRow,
    "id" | "project_id" | "connection_id" | "external_ticket_id"
  >,
  branchName: string,
) {
  const conflict = await db.query(
    `SELECT 1 FROM forgia_implementation
WHERE project_id=$1 AND connection_id IS NOT DISTINCT FROM $2
AND external_ticket_id=$3 AND branch_name=$4 AND id<>$5 LIMIT 1`,
    [
      ticket.project_id,
      ticket.connection_id,
      ticket.external_ticket_id,
      branchName,
      ticket.id,
    ],
  );
  if (conflict.rowCount)
    fail(409, "Questo branch è già in uso per lo stesso ticket.");
}

export async function lockOwnerImplementation(
  db: pg.PoolClient,
  actor: string,
  projectId: string,
  implementationId: string,
  revision: number,
): Promise<{ orgId: string; row: StoredImplementationRow }> {
  await lockProjects(db);
  const orgId = await currentOrganizationId(db);
  const row = await readImplementationRow(
    db,
    actor,
    projectId,
    implementationId,
    {
      forUpdate: true,
      requireOwner: true,
    },
  );
  assertImplementationRevision(row.revision, revision);
  return { orgId, row };
}

export async function applyAiSelectionOverrides(
  db: pg.PoolClient,
  actor: string,
  row: Pick<
    StoredImplementationRow,
    "default_provider" | "default_model" | "role_models"
  >,
  input: {
    ai?: AiSelection;
    roleModels?: Partial<Record<ImplementationRole, AiSelection>>;
  },
) {
  let defaultProvider = row.default_provider;
  let defaultModel = row.default_model;
  if (input.ai) {
    await interviewAi(db, actor, input.ai);
    defaultProvider = input.ai.provider;
    defaultModel = input.ai.model;
  }
  const roleModels = { ...(row.role_models ?? {}) };
  if (input.roleModels) {
    for (const role of implementationRoleSchema.options) {
      const override = input.roleModels[role];
      if (override) {
        roleModels[role] = await interviewAi(db, actor, override);
      }
    }
  }
  return { defaultProvider, defaultModel, roleModels };
}

export async function readImplementationRow(
  db: pg.PoolClient,
  actor: string,
  projectId: string,
  implementationId: string,
  options: {
    forUpdate?: boolean;
    forShare?: boolean;
    requireOwner?: boolean;
  } = {},
): Promise<StoredImplementationRow> {
  if (options.requireOwner) {
    await authorizeProjectImplementationWrite(db, actor, projectId);
  } else {
    await authorizeProjectImplementationRead(db, actor, projectId);
  }
  const row = (
    await db.query<StoredImplementationRow>(
      `SELECT i.*, coalesce(u.name, 'Utente rimosso') AS owner_name
       FROM forgia_implementation i
       LEFT JOIN public."user" u ON u.id = i.owner_id
       WHERE i.id = $1 AND i.project_id = $2
       ${options.forUpdate ? "FOR UPDATE OF i" : options.forShare ? "FOR SHARE OF i" : ""}`,
      [implementationId, projectId],
    )
  ).rows[0];
  if (!row) fail(404, "Implementazione non trovata.");
  if (options.requireOwner) assertImplementationOwner(row, actor);
  return row;
}

export async function resolveEffectiveSettings(
  db: pg.PoolClient,
  projectId: string,
): Promise<ImplementationEffectiveSettings> {
  const cfg = getConfig().implementation;
  const defaults = {
    timeoutMs: cfg.defaultTimeoutMs,
    maxReviewCycles: cfg.maxReviewCycles,
    workspaceRetentionDays: cfg.workspaceRetentionDays,
    artifactRetentionPushedDays: cfg.artifactPushedDays,
    artifactRetentionUnpushedDays: cfg.artifactUnpushedDays,
  };
  const row = (
    await db.query<{
      revision: number;
      timeout_ms: number | null;
      max_review_cycles: number | null;
      workspace_retention_days: number | null;
      artifact_retention_pushed_days: number | null;
      artifact_retention_unpushed_days: number | null;
    }>(
      `SELECT revision, timeout_ms, max_review_cycles, workspace_retention_days,
              artifact_retention_pushed_days, artifact_retention_unpushed_days
       FROM forgia_implementation_project_settings
       WHERE project_id = $1`,
      [projectId],
    )
  ).rows[0];
  const overrides = {
    timeoutMs: row?.timeout_ms ?? null,
    maxReviewCycles: row?.max_review_cycles ?? null,
    workspaceRetentionDays: row?.workspace_retention_days ?? null,
    artifactRetentionPushedDays: row?.artifact_retention_pushed_days ?? null,
    artifactRetentionUnpushedDays:
      row?.artifact_retention_unpushed_days ?? null,
  };
  return {
    revision: row?.revision ?? 0,
    defaults,
    overrides,
    effective: {
      timeoutMs: overrides.timeoutMs ?? defaults.timeoutMs,
      maxReviewCycles: overrides.maxReviewCycles ?? defaults.maxReviewCycles,
      workspaceRetentionDays:
        overrides.workspaceRetentionDays ?? defaults.workspaceRetentionDays,
      artifactRetentionPushedDays:
        overrides.artifactRetentionPushedDays ??
        defaults.artifactRetentionPushedDays,
      artifactRetentionUnpushedDays:
        overrides.artifactRetentionUnpushedDays ??
        defaults.artifactRetentionUnpushedDays,
    },
  };
}

export async function appendImplementationMessage(
  db: pg.PoolClient,
  input: {
    id: string;
    implementationId: string;
    role: ImplementationMessageRecord["role"];
    cycle: number;
    kind: ImplementationMessageRecord["kind"];
    content: string;
    metadata?: Record<string, unknown>;
  },
): Promise<number> {
  const next = (
    await db.query<{ seq: number }>(
      `SELECT coalesce(max(seq), 0) + 1 AS seq
       FROM forgia_implementation_message
       WHERE implementation_id = $1`,
      [input.implementationId],
    )
  ).rows[0]!.seq;
  await db.query(
    `INSERT INTO forgia_implementation_message
       (id, implementation_id, seq, role, cycle, kind, content, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
    [
      input.id,
      input.implementationId,
      next,
      input.role,
      input.cycle,
      input.kind,
      input.content.slice(0, implementationLimits.maxMessageLength),
      JSON.stringify(input.metadata ?? {}),
    ],
  );
  return next;
}

export async function appendImplementationCheckpoint(
  db: pg.PoolClient,
  input: {
    id: string;
    implementationId: string;
    jobId: string;
    cycle: number;
    phase: ImplementationCheckpointRecord["phase"];
    status: ImplementationCheckpointRecord["status"];
    summary: string;
    payload?: Record<string, unknown>;
  },
): Promise<number> {
  const next = (
    await db.query<{ seq: number }>(
      `SELECT coalesce(max(seq), 0) + 1 AS seq
       FROM forgia_implementation_checkpoint
       WHERE implementation_id = $1`,
      [input.implementationId],
    )
  ).rows[0]!.seq;
  await db.query(
    `INSERT INTO forgia_implementation_checkpoint
       (id, implementation_id, job_id, seq, cycle, phase, status, summary, payload)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
    [
      input.id,
      input.implementationId,
      input.jobId,
      next,
      input.cycle,
      input.phase,
      input.status,
      input.summary.slice(0, 1000),
      JSON.stringify(input.payload ?? {}),
    ],
  );
  return next;
}

async function loadJobsForImplementations(
  orgId: string,
  implementationIds: string[],
): Promise<Map<string, ImplementationActiveJob>> {
  const map = new Map<string, ImplementationActiveJob>();
  if (!implementationIds.length) return map;
  const tenant = getDatabase();
  const rows = (
    await tenant.query<{
      id: string;
      implementation_id: string;
      kind: ImplementationActiveJob["kind"];
      state: ImplementationActiveJob["state"];
      heartbeat_at: Date | null;
      deadline_at: Date;
      attempts: number;
      max_attempts: number;
      cancel_requested: boolean;
      error_code: string | null;
      created_at: Date;
      started_at: Date | null;
      finished_at: Date | null;
      queue_position: number | null;
      queue_length: number | null;
    }>(
      `WITH queued AS (
         SELECT id,pos,total FROM public.forgia_queue_positions
       ), ranked AS (
         SELECT j.*, q.pos AS queue_position, q.total AS queue_length,
                row_number() OVER (
                  PARTITION BY j.implementation_id
                  ORDER BY CASE WHEN j.state IN ('queued','running') THEN 0 ELSE 1 END,
                           j.created_at DESC
                ) AS rn
         FROM public.forgia_implementation_job j
         LEFT JOIN queued q ON q.id = j.id
         WHERE j.organization_id = $1 AND j.implementation_id = ANY($2::uuid[])
       )
       SELECT id, implementation_id, kind, state, heartbeat_at, deadline_at,
              attempts, max_attempts, cancel_requested, error_code,
              created_at, started_at, finished_at,
              queue_position::int, queue_length::int
       FROM ranked WHERE rn = 1`,
      [orgId, implementationIds],
    )
  ).rows;
  for (const row of rows) {
    map.set(row.implementation_id, {
      id: row.id,
      kind: row.kind,
      state: row.state,
      queuePosition: row.state === "queued" ? row.queue_position : null,
      queueLength: row.state === "queued" ? row.queue_length : null,
      heartbeatAt: row.heartbeat_at?.toISOString() ?? null,
      deadlineAt: row.deadline_at.toISOString(),
      attempts: row.attempts,
      maxAttempts: row.max_attempts,
      cancelRequested: row.cancel_requested,
      errorCode: row.error_code,
      createdAt: row.created_at.toISOString(),
      startedAt: row.started_at?.toISOString() ?? null,
      finishedAt: row.finished_at?.toISOString() ?? null,
    });
  }
  return map;
}

export async function listImplementations(
  actor: string,
  projectId: string,
  orgId: string,
  {
    page = 1,
    pageSize = 100,
    states,
    q = "",
  }: ActivityPage<ImplementationSummary["state"]> & { q?: string } = {},
): Promise<ActivityList<ImplementationSummary>> {
  const { rows, counts } = await transaction(async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await authorizeProjectImplementationRead(db, actor, projectId);
    const filter = `i.project_id=$1 AND ($2::text[] IS NULL OR i.state=ANY($2))
    AND ($3='' OR strpos(lower(concat_ws(chr(10),i.external_ticket_id,i.ticket_snapshot->>'title',i.branch_name,i.state,i.cycle_count)),lower($3))>0
    OR ($3 ~ '^[0-9]+$' AND strpos((SELECT count(*)::text FROM forgia_implementation_repo r WHERE r.implementation_id=i.id),$3)>0))`;
    const params = [projectId, states?.length ? states : null, q.trim()];
    const counts = await db.query<{ total: number; active: boolean }>(
      `SELECT count(*) FILTER(WHERE ${filter})::int AS total,
    count(*) FILTER(WHERE i.state IN ('queued','running','pushing'))>0 AS active
    FROM forgia_implementation i WHERE i.project_id=$1`,
      params,
    );
    const rows = (
      await db.query<{
        id: string;
        owner_id: string;
        owner_name: string;
        connection_id: string | null;
        external_ticket_id: string;
        ticket_title: string;
        branch_name: string;
        state: ImplementationSummary["state"];
        prepared_repositories: number;
        current_phase: ImplementationSummary["currentPhase"];
        cycle_count: number;
        max_review_cycles: number;
        repo_count: number;
        pushed_repo_count: number;
        workspace_status: ImplementationSummary["workspaceStatus"];
        created_at: Date;
        updated_at: Date;
      }>(
        `SELECT i.id, i.owner_id, coalesce(u.name, 'Utente rimosso') AS owner_name,
                i.connection_id::text, i.external_ticket_id,
                coalesce(i.ticket_snapshot->>'title', i.external_ticket_id) AS ticket_title,
                i.branch_name, i.state, i.current_phase, i.prepared_repositories, i.cycle_count, i.max_review_cycles,
                (SELECT count(*)::int FROM forgia_implementation_repo r WHERE r.implementation_id = i.id) AS repo_count,
                (SELECT count(*)::int FROM forgia_implementation_repo r WHERE r.implementation_id = i.id AND r.push_state = 'pushed') AS pushed_repo_count,
                i.workspace_status, i.created_at, i.updated_at
         FROM forgia_implementation i
         LEFT JOIN public."user" u ON u.id = i.owner_id
         WHERE ${filter}
         ORDER BY i.updated_at DESC, i.id DESC
         LIMIT $4 OFFSET $5`,
        [...params, pageSize, (page - 1) * pageSize],
      )
    ).rows;
    return { rows, counts: counts.rows[0]! };
  });
  const jobs = await loadJobsForImplementations(
    orgId,
    rows.map((row) => row.id),
  );
  return {
    ...counts,
    items: rows.map((row) => {
      const job = jobs.get(row.id) ?? null;
      return {
        id: row.id,
        ownerId: row.owner_id,
        ownerName: row.owner_name,
        isOwner: row.owner_id === actor,
        connectionId: row.connection_id,
        externalTicketId: row.external_ticket_id,
        ticketTitle: row.ticket_title,
        branchName: row.branch_name,
        state: row.state,
        currentPhase: row.current_phase,
        preparedRepositories: row.prepared_repositories,
        cycleCount: row.cycle_count,
        maxReviewCycles: row.max_review_cycles,
        repositoryCount: row.repo_count,
        pushedRepoCount: row.pushed_repo_count,
        workspaceStatus: row.workspace_status,
        activeJob: job
          ? {
              id: job.id,
              state: job.state,
              kind: job.kind,
              queuePosition: job.queuePosition,
              heartbeatAt: job.heartbeatAt,
              cancelRequested: job.cancelRequested,
            }
          : null,
        createdAt: row.created_at.toISOString(),
        updatedAt: row.updated_at.toISOString(),
      };
    }),
  };
}

export async function getImplementationDetail(
  actor: string,
  projectId: string,
  implementationId: string,
  orgId: string,
  pagination?: {
    beforeMessageSeq?: number;
    beforeCheckpointSeq?: number;
    limit?: number;
  },
): Promise<ImplementationDetail> {
  const limit = Math.min(Math.max(pagination?.limit ?? 500, 1), 500);
  const data = await transaction(async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const row = await readImplementationRow(
      db,
      actor,
      projectId,
      implementationId,
    );
    const repos = (
      await db.query<StoredImplementationRepoRow>(
        `SELECT r.*,
                (repo.token_encrypted IS NOT NULL) AS has_saved_credential,
                repo.visibility
         FROM forgia_implementation_repo r
         LEFT JOIN forgia_repository repo ON repo.id = r.repository_id
         WHERE r.implementation_id = $1
         ORDER BY lower(r.repository_name), r.id`,
        [implementationId],
      )
    ).rows;
    const messageParams: (string | number)[] = [implementationId];
    const messageWhere = pagination?.beforeMessageSeq
      ? `AND seq < $${messageParams.push(pagination.beforeMessageSeq)}`
      : "";
    const messagesRaw = (
      await db.query<{
        id: string;
        seq: number;
        role: ImplementationMessageRecord["role"];
        cycle: number;
        kind: ImplementationMessageRecord["kind"];
        content: string;
        metadata: Record<string, unknown>;
        created_at: Date;
      }>(
        `SELECT id, seq, role, cycle, kind, content, metadata, created_at
         FROM forgia_implementation_message
         WHERE implementation_id = $1 ${messageWhere}
         ORDER BY seq DESC
         LIMIT $${messageParams.push(limit + 1)}`,
        messageParams,
      )
    ).rows;
    const messagesHasMore = messagesRaw.length > limit;
    const messages = messagesRaw.slice(0, limit).reverse();
    const messagesTotal = (
      await db.query<{ cnt: number }>(
        "SELECT count(*)::int AS cnt FROM forgia_implementation_message WHERE implementation_id = $1",
        [implementationId],
      )
    ).rows[0]!.cnt;

    const cpParams: (string | number)[] = [implementationId];
    const cpWhere = pagination?.beforeCheckpointSeq
      ? `AND seq < $${cpParams.push(pagination.beforeCheckpointSeq)}`
      : "";
    const checkpointsRaw = (
      await db.query<{
        id: string;
        job_id: string;
        seq: number;
        cycle: number;
        phase: ImplementationCheckpointRecord["phase"];
        status: ImplementationCheckpointRecord["status"];
        summary: string;
        payload: Record<string, unknown>;
        created_at: Date;
      }>(
        `SELECT id, job_id, seq, cycle, phase, status, summary, payload, created_at
         FROM forgia_implementation_checkpoint
         WHERE implementation_id = $1 ${cpWhere}
         ORDER BY seq DESC
         LIMIT $${cpParams.push(limit + 1)}`,
        cpParams,
      )
    ).rows;
    const checkpointsHasMore = checkpointsRaw.length > limit;
    const checkpoints = checkpointsRaw.slice(0, limit).reverse();
    const checkpointsTotal = (
      await db.query<{ cnt: number }>(
        "SELECT count(*)::int AS cnt FROM forgia_implementation_checkpoint WHERE implementation_id = $1",
        [implementationId],
      )
    ).rows[0]!.cnt;

    return {
      row,
      repos,
      messages,
      messagesTotal,
      messagesHasMore,
      checkpoints,
      checkpointsTotal,
      checkpointsHasMore,
    };
  });

  const jobs = await loadJobsForImplementations(orgId, [implementationId]);
  const ruleCount = data.row.ai_exclusion_policy.repositories.reduce(
    (sum, item) => sum + item.rules.length,
    0,
  );
  return {
    id: data.row.id,
    projectId: data.row.project_id,
    ownerId: data.row.owner_id,
    ownerName: data.row.owner_name ?? "Utente",
    isOwner: data.row.owner_id === actor,
    connectionId: data.row.connection_id,
    externalTicketId: data.row.external_ticket_id,
    ticketSnapshot: {
      id: data.row.ticket_snapshot.id,
      title: data.row.ticket_snapshot.title,
      description: data.row.ticket_snapshot.description,
      status: data.row.ticket_snapshot.status,
      url: data.row.ticket_snapshot.url,
      ...(data.row.ticket_snapshot.key
        ? { key: data.row.ticket_snapshot.key }
        : {}),
    },
    branchName: data.row.branch_name,
    state: data.row.state,
    revision: data.row.revision,
    currentPhase: data.row.current_phase,
    preparedRepositories: data.row.prepared_repositories,
    cycleCount: data.row.cycle_count,
    maxReviewCycles: data.row.max_review_cycles,
    timeoutMs: data.row.timeout_ms,
    workspaceRetentionDays: data.row.workspace_retention_days,
    artifactRetentionPushedDays: data.row.artifact_retention_pushed_days,
    artifactRetentionUnpushedDays: data.row.artifact_retention_unpushed_days,
    defaultProvider: data.row.default_provider,
    defaultModel: data.row.default_model,
    roleModels: data.row.role_models ?? {},
    exclusions: {
      capturedAt: data.row.ai_exclusion_policy.capturedAt ?? null,
      ruleCount,
    },
    useProjectKnowledge: data.row.use_project_knowledge,
    useOrganizationKnowledge: data.row.use_organization_knowledge,
    latestPlan: data.row.latest_plan,
    latestReview: data.row.latest_review,
    latestSummary: data.row.latest_summary,
    usage: data.row.usage,
    pendingPush: data.row.pending_push,
    workspaceStatus: data.row.workspace_status,
    artifactsExpireAt: data.row.artifacts_expire_at?.toISOString() ?? null,
    workspaceExpireAt: data.row.workspace_expire_at?.toISOString() ?? null,
    lastErrorCode: data.row.last_error_code,
    repositories: data.repos.map((repo) => ({
      id: repo.id,
      repositoryId: repo.repository_id,
      repositoryName: repo.repository_name,
      baseBranch: repo.base_branch,
      baseCommit: repo.base_commit,
      headCommit: repo.head_commit,
      pushState: repo.push_state,
      pushedBranch: repo.pushed_branch,
      pushedCommit: repo.pushed_commit,
      pushedAt: repo.pushed_at?.toISOString() ?? null,
      diffStats: repo.diff_stats,
      hasDiffArtifact: repo.has_diff_artifact,
      lastErrorCode: repo.last_error_code,
      hasSavedCredential: Boolean(repo.has_saved_credential),
      visibility: repo.visibility ?? null,
    })),
    messages: data.messages.map((message) => ({
      id: message.id,
      seq: message.seq,
      role: message.role,
      cycle: message.cycle,
      kind: message.kind,
      content: message.content,
      metadata: message.metadata,
      createdAt: message.created_at.toISOString(),
    })),
    messagesTotal: data.messagesTotal,
    messagesHasMore: data.messagesHasMore,
    checkpoints: data.checkpoints.map((checkpoint) => ({
      id: checkpoint.id,
      jobId: checkpoint.job_id,
      seq: checkpoint.seq,
      cycle: checkpoint.cycle,
      phase: checkpoint.phase,
      status: checkpoint.status,
      summary: checkpoint.summary,
      payload: checkpoint.payload,
      createdAt: checkpoint.created_at.toISOString(),
    })),
    checkpointsTotal: data.checkpointsTotal,
    checkpointsHasMore: data.checkpointsHasMore,
    activeJob: jobs.get(implementationId) ?? null,
    createdAt: data.row.created_at.toISOString(),
    updatedAt: data.row.updated_at.toISOString(),
  };
}

export function roleAiSelection(
  row: Pick<
    StoredImplementationRow,
    "default_provider" | "default_model" | "role_models"
  >,
  role: ImplementationRole,
): { provider: ImplementationDetail["defaultProvider"]; model: string } {
  const override = row.role_models?.[role];
  if (override) {
    return { provider: override.provider, model: override.model };
  }
  return { provider: row.default_provider, model: row.default_model };
}
