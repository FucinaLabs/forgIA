import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import type pg from "pg";
import { getConfig } from "../../lib/config";
import {
  getOrganizationDatabase,
  getRootDatabase,
  transaction,
} from "../../lib/database";
import { decryptValue } from "../../lib/encryption";
import { acquireAi } from "../ai/service";
import {
  implementationWorkspacePath,
  readWorkspaceDiff,
  workspaceExists,
} from "../repositories/git-workspace";
import { recordDiagnostic } from "../audit/diagnostics";
import type { ImplStepInput } from "../../../shared/schemas/implementations";
import {
  consumeSseStream,
  type ImplementationRole,
} from "../../../shared/schemas/implementations";
import {
  deleteEncryptedDiffArtifact,
  writeEncryptedDiffArtifact,
} from "./artifact-storage";
import { emitImplementationEvent } from "./events";
import {
  executeImplStep,
  ImplRuntimeError,
  openImplStepStream,
} from "./transport";
import {
  appendImplementationCheckpoint,
  appendImplementationMessage,
  roleAiSelection,
  type StoredImplementationRepoRow,
  type StoredImplementationRow,
} from "./store";

const WORKER_ID = `${hostname()}-${process.pid}`;
const LEASE_SECONDS = 90;
const HEARTBEAT_INTERVAL_MS = 20_000;
const POLL_INTERVAL_MS = 2_500;

const activeJobs = new Set<string>();
const activeStepsByImpl = new Map<string, string>();
let schedulerTimer: ReturnType<typeof setInterval> | undefined;
let pumping = false;

export function activeStepIdForImplementation(
  implementationId: string,
): string | undefined {
  return activeStepsByImpl.get(implementationId);
}

interface ClaimedJob {
  id: string;
  organization_id: string;
  project_id: string;
  implementation_id: string;
  owner_id: string;
  kind: "initial" | "followup" | "resume";
  lease_token: string;
  deadline_at: Date;
  attempts: number;
  max_attempts: number;
  resume_from_seq: number;
  schema_name: string;
}

let lastStaleSweepAt = 0;

async function openOrgDbForId(organizationId: string) {
  const org = (
    await getRootDatabase().query<{ schema_name: string }>(
      "SELECT schema_name FROM public.forgia_organization WHERE id = $1",
      [organizationId],
    )
  ).rows[0];
  if (!org) return null;
  return getOrganizationDatabase(organizationId, org.schema_name);
}

async function syncTerminalExpiredJob(row: {
  organization_id: string;
  implementation_id: string;
  state: "failed" | "cancelled";
}) {
  const orgDb = await openOrgDbForId(row.organization_id);
  if (!orgDb) return;
  const nextState = row.state === "cancelled" ? "cancelled" : "failed";
  const errorCode = row.state === "cancelled" ? "cancelled" : "worker-failed";
  const updated = await transaction(async (db) => {
    const rowUpdated = (
      await db.query<{ cycle_count: number }>(
        `UPDATE forgia_implementation
         SET state = $2,
             current_phase = CASE WHEN $2 = 'failed' THEN 'awaiting_user' ELSE current_phase END,
             last_error_code = $3,
             workspace_expire_at = NULL,
             artifacts_expire_at = CASE
               WHEN artifact_retention_unpushed_days > 0 THEN now() + make_interval(days => artifact_retention_unpushed_days)
               ELSE NULL
             END,
             revision = revision + 1,
             updated_at = now()
         WHERE id = $1 AND state = 'running'
         RETURNING cycle_count`,
        [row.implementation_id, nextState, errorCode],
      )
    ).rows[0];
    if (!rowUpdated) return null;
    await appendImplementationMessage(db, {
      id: randomUUID(),
      implementationId: row.implementation_id,
      role: "system",
      cycle: rowUpdated.cycle_count,
      kind: "status",
      content:
        nextState === "cancelled"
          ? "Esecuzione annullata dopo scadenza del lease. Workspace e checkpoint sono conservati."
          : "Esecuzione interrotta dopo il numero massimo di tentativi (lease scaduto). Workspace e checkpoint sono conservati per la ripresa.",
    });
    return rowUpdated;
  }, orgDb);
  if (!updated) return;
  emitImplementationEvent(row.implementation_id, {
    type: "state",
    state: nextState,
    code: errorCode,
  });
}

async function syncRequeuedExpiredJob(row: {
  organization_id: string;
  implementation_id: string;
}) {
  const orgDb = await openOrgDbForId(row.organization_id);
  if (!orgDb) return;
  const res = await orgDb.query(
    `UPDATE forgia_implementation
     SET state = 'queued',
         revision = revision + 1,
         updated_at = now()
     WHERE id = $1 AND state = 'running'`,
    [row.implementation_id],
  );
  if (res.rowCount) {
    emitImplementationEvent(row.implementation_id, {
      type: "state",
      state: "queued",
    });
  }
}

export async function recoverExpiredLeases(): Promise<void> {
  const root = getRootDatabase();
  // Return crashed/orphaned running jobs back to queued (up to max_attempts) or mark terminal AND sync org row.
  const expired = (
    await root.query<{
      organization_id: string;
      implementation_id: string;
      state: "queued" | "failed" | "cancelled";
    }>(
      `UPDATE public.forgia_implementation_job
       SET state = CASE
             WHEN cancel_requested = true THEN 'cancelled'
             WHEN attempts < max_attempts THEN 'queued'
             ELSE 'failed'
           END,
           worker_id = NULL,
           lease_token = NULL,
           lease_expires_at = NULL,
           retry_after = CASE
             WHEN cancel_requested = false AND attempts < max_attempts THEN now() + interval '5 seconds'
             ELSE retry_after
           END,
           error_code = CASE
             WHEN cancel_requested = true THEN 'cancelled'
             WHEN attempts >= max_attempts THEN 'worker-failed'
             ELSE error_code
           END,
           finished_at = CASE
             WHEN attempts >= max_attempts OR cancel_requested = true THEN now()
             ELSE finished_at
           END,
           updated_at = now()
       WHERE state = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at < now()
       RETURNING organization_id, implementation_id, state`,
    )
  ).rows;
  for (const row of expired) {
    if (row.state === "queued") {
      await syncRequeuedExpiredJob({
        organization_id: row.organization_id,
        implementation_id: row.implementation_id,
      }).catch(() => undefined);
    } else {
      await syncTerminalExpiredJob({
        organization_id: row.organization_id,
        implementation_id: row.implementation_id,
        state: row.state,
      }).catch(() => undefined);
    }
  }
}

export async function recoverStaleImplementations(
  force = false,
): Promise<void> {
  const now = Date.now();
  if (!force && now - lastStaleSweepAt < 60_000) return;
  lastStaleSweepAt = now;
  const root = getRootDatabase();
  const orgs = (
    await root.query<{ id: string; schema_name: string }>(
      "SELECT id, schema_name FROM public.forgia_organization ORDER BY id",
    )
  ).rows;
  for (const org of orgs) {
    try {
      const orgDb = getOrganizationDatabase(org.id, org.schema_name);
      const stalePush = await transaction(async (db) => {
        const rows = (
          await db.query<{
            id: string;
            state: "uncertain" | "ready_for_review";
            code: string;
            pending_repo_id: string | null;
          }>(
            `UPDATE forgia_implementation
             SET state = CASE WHEN pending_push IS NOT NULL THEN 'uncertain' ELSE 'ready_for_review' END,
                 current_phase = CASE WHEN pending_push IS NOT NULL THEN current_phase ELSE 'awaiting_user' END,
                 last_error_code = CASE WHEN pending_push IS NOT NULL THEN 'git-push-uncertain' ELSE 'git-push-failed' END,
                 revision = revision + 1,
                 updated_at = now()
             WHERE state = 'pushing' AND updated_at < now() - interval '15 minutes'
             RETURNING id, state, last_error_code AS code, pending_push->>'repositoryId' AS pending_repo_id`,
          )
        ).rows;
        for (const row of rows) {
          if (row.state === "uncertain") {
            await db.query(
              `UPDATE forgia_implementation_repo
               SET push_state = 'uncertain', last_error_code = 'git-push-uncertain'
               WHERE implementation_id = $1 AND (repository_id::text = $2 OR push_state = 'pushing')`,
              [row.id, row.pending_repo_id],
            );
          } else {
            await db.query(
              `UPDATE forgia_implementation_repo
               SET push_state = 'failed', last_error_code = 'git-push-failed'
               WHERE implementation_id = $1 AND push_state = 'pushing'`,
              [row.id],
            );
          }
        }
        return rows;
      }, orgDb);
      for (const row of stalePush) {
        emitImplementationEvent(row.id, {
          type: "state",
          state: row.state,
          code: row.code,
        });
      }
      const queuedRows = (
        await orgDb.query<{ id: string; cycle_count: number }>(
          `SELECT id, cycle_count FROM forgia_implementation
           WHERE state = 'queued' AND updated_at < now() - interval '2 minutes'`,
        )
      ).rows;
      for (const q of queuedRows) {
        const activeJob = (
          await root.query<{ id: string }>(
            `SELECT id FROM public.forgia_implementation_job
             WHERE organization_id = $1 AND implementation_id = $2 AND state IN ('queued', 'running')
             LIMIT 1`,
            [org.id, q.id],
          )
        ).rows[0];
        if (activeJob) continue;
        const paused = await transaction(async (db) => {
          const res = await db.query(
            `UPDATE forgia_implementation
             SET state = 'paused', last_error_code = 'worker-failed',
                 revision = revision + 1, updated_at = now()
             WHERE id = $1 AND state = 'queued'`,
            [q.id],
          );
          if (!res.rowCount) return false;
          await appendImplementationMessage(db, {
            id: randomUUID(),
            implementationId: q.id,
            role: "system",
            cycle: q.cycle_count,
            kind: "status",
            content:
              "Nessun job attivo trovato in coda: l’implementazione è stata messa in pausa e può essere ripresa.",
          });
          return true;
        }, orgDb);
        if (paused) {
          emitImplementationEvent(q.id, {
            type: "state",
            state: "paused",
            code: "worker-failed",
          });
        }
      }
    } catch {
      /* Continue sweeping remaining organizations. */
    }
  }
}

export async function claimNextFairJob(): Promise<ClaimedJob | null> {
  const cfg = getConfig().implementation;
  if (activeJobs.size >= cfg.workers) return null;
  const root = getRootDatabase();
  const leaseToken = randomUUID();
  return transaction(async (db) => {
    // Fair scheduling: prioritize organizations and users with fewer currently running jobs.
    const row = (
      await db.query<ClaimedJob>(
        `WITH org_load AS (
           SELECT organization_id, count(*)::int AS cnt
           FROM public.forgia_implementation_job
           WHERE state = 'running'
           GROUP BY organization_id
         ), user_load AS (
           SELECT organization_id, owner_id, count(*)::int AS cnt
           FROM public.forgia_implementation_job
           WHERE state = 'running'
           GROUP BY organization_id, owner_id
         ), candidate AS (
           SELECT j.id
           FROM public.forgia_implementation_job j
           LEFT JOIN org_load ol ON ol.organization_id = j.organization_id
           LEFT JOIN user_load ul ON ul.organization_id = j.organization_id AND ul.owner_id = j.owner_id
           WHERE j.state = 'queued'
             AND j.cancel_requested = false
             AND (j.retry_after IS NULL OR j.retry_after <= now())
             AND coalesce(ol.cnt, 0) < $1
             AND coalesce(ul.cnt, 0) < $2
           ORDER BY coalesce(ol.cnt, 0) ASC,
                    coalesce(ul.cnt, 0) ASC,
                    j.priority DESC,
                    j.created_at ASC
           LIMIT 1
           FOR UPDATE OF j SKIP LOCKED
         )
         UPDATE public.forgia_implementation_job j
         SET state = 'running',
             worker_id = $3,
             lease_token = $4,
             lease_expires_at = now() + make_interval(secs => $5),
             heartbeat_at = now(),
             attempts = j.attempts + 1,
             started_at = COALESCE(j.started_at, now()),
             deadline_at = CASE
               WHEN j.attempts = 0 AND j.timeout_ms IS NOT NULL
                 THEN now() + make_interval(secs => greatest(j.timeout_ms, 60000) / 1000.0)
               ELSE j.deadline_at
             END,
             updated_at = now()
         FROM candidate c, public.forgia_organization o
         WHERE j.id = c.id AND o.id = j.organization_id
         RETURNING j.id, j.organization_id, j.project_id, j.implementation_id, j.owner_id,
                   j.kind, j.lease_token, j.deadline_at, j.attempts, j.max_attempts,
                   j.resume_from_seq, o.schema_name`,
        [
          cfg.maxConcurrentPerOrg,
          cfg.maxConcurrentPerUser,
          WORKER_ID,
          leaseToken,
          LEASE_SECONDS,
        ],
      )
    ).rows[0];
    return row ?? null;
  }, root);
}

async function isCancelRequested(job: ClaimedJob): Promise<boolean> {
  const row = (
    await getRootDatabase().query<{ cancel_requested: boolean }>(
      "SELECT cancel_requested FROM public.forgia_implementation_job WHERE id = $1 AND lease_token = $2",
      [job.id, job.lease_token],
    )
  ).rows[0];
  return !row || row.cancel_requested;
}

async function finishJob(
  job: ClaimedJob,
  state: "completed" | "failed" | "cancelled",
  errorCode: string | null = null,
) {
  await getRootDatabase().query(
    `UPDATE public.forgia_implementation_job
     SET state = $3, error_code = $4, lease_token = NULL, lease_expires_at = NULL,
         finished_at = now(), updated_at = now()
     WHERE id = $1 AND lease_token = $2`,
    [job.id, job.lease_token, state, errorCode],
  );
}

function addUsage(
  current: StoredImplementationRow["usage"],
  delta:
    | { input: number; output: number; cacheRead: number; cacheWrite: number }
    | undefined,
) {
  if (!delta) return current;
  return {
    input: (current?.input ?? 0) + delta.input,
    output: (current?.output ?? 0) + delta.output,
    cacheRead: (current?.cacheRead ?? 0) + delta.cacheRead,
    cacheWrite: (current?.cacheWrite ?? 0) + delta.cacheWrite,
  };
}

async function loadKnowledgeEntries(
  db: pg.PoolClient,
  orgId: string,
  projectId: string,
  useProject: boolean,
  useOrganization: boolean,
) {
  const projectKnowledge: ImplStepInput["projectKnowledge"] = [];
  if (useProject) {
    const rows = (
      await db.query<{
        id: string;
        title: string;
        category:
          "architecture" | "domain" | "decisions" | "conventions" | "other";
        content: string | null;
        content_encrypted: Buffer | null;
      }>(
        `SELECT id, title, category, content, content_encrypted
         FROM forgia_project_knowledge
         WHERE project_id = $1 AND enabled = true
         ORDER BY updated_at DESC LIMIT 20`,
        [projectId],
      )
    ).rows;
    for (const row of rows) {
      const content = row.content_encrypted
        ? decryptValue(
            row.content_encrypted,
            "knowledge-content",
            `${orgId}:project:${projectId}:${row.id}`,
          )
        : row.content || "";
      if (content) {
        projectKnowledge.push({
          title: row.title.slice(0, 160),
          category: row.category,
          content: content.slice(0, 65_536),
        });
      }
    }
  }
  const organizationKnowledge: ImplStepInput["organizationKnowledge"] = [];
  if (useOrganization) {
    const rows = (
      await db.query<{
        id: string;
        title: string;
        category:
          "architecture" | "domain" | "decisions" | "conventions" | "other";
        content: string | null;
        content_encrypted: Buffer | null;
      }>(
        `SELECT id, title, category, content, content_encrypted
         FROM forgia_organization_knowledge
         WHERE enabled = true
         ORDER BY updated_at DESC LIMIT 20`,
      )
    ).rows;
    for (const row of rows) {
      const content = row.content_encrypted
        ? decryptValue(
            row.content_encrypted,
            "knowledge-content",
            `${orgId}:organization:${row.id}`,
          )
        : row.content || "";
      if (content) {
        organizationKnowledge.push({
          title: row.title.slice(0, 160),
          category: row.category,
          content: content.slice(0, 65_536),
        });
      }
    }
  }
  return {
    projectKnowledge: projectKnowledge.length ? projectKnowledge : undefined,
    organizationKnowledge: organizationKnowledge.length
      ? organizationKnowledge
      : undefined,
  };
}

export async function captureDiffSnapshots(
  orgDb: ReturnType<typeof getOrganizationDatabase>,
  job: ClaimedJob,
  repos: StoredImplementationRepoRow[],
): Promise<string> {
  const summaries: string[] = [];
  for (const repo of repos) {
    if (!repo.repository_id) continue;
    const wsDir = implementationWorkspacePath(
      job.organization_id,
      job.project_id,
      job.implementation_id,
      repo.repository_id,
    );
    if (!(await workspaceExists(wsDir))) continue;
    try {
      const { stats, diffText, headCommit } = await readWorkspaceDiff(
        wsDir,
        repo.base_commit,
      );
      if (diffText.trim()) {
        await writeEncryptedDiffArtifact(
          job.organization_id,
          job.implementation_id,
          repo.id,
          diffText,
        );
      } else {
        await deleteEncryptedDiffArtifact(
          job.organization_id,
          job.implementation_id,
          repo.id,
        ).catch(() => undefined);
      }
      await orgDb.query(
        `UPDATE forgia_implementation_repo
         SET diff_stats = $2::jsonb, head_commit = $3, has_diff_artifact = $4
         WHERE id = $1`,
        [repo.id, JSON.stringify(stats), headCommit, !!diffText.trim()],
      );
      summaries.push(
        `Repository ${repo.repository_name}: ${stats.filesChanged} file, +${stats.insertions} -${stats.deletions}` +
          (diffText.trim() ? `\n${diffText.slice(0, 12_000)}` : ""),
      );
    } catch {
      summaries.push(
        `Repository ${repo.repository_name}: diff non disponibile.`,
      );
    }
  }
  return summaries.join("\n\n").slice(0, 64_000);
}

async function relayStepStream(
  implementationId: string,
  stepId: string,
  signal: AbortSignal,
): Promise<void> {
  const res = await openImplStepStream(stepId, signal);
  if (!res?.body) return;
  await consumeSseStream(res.body, signal, (raw) => {
    const ev = raw as {
      type?: "stage" | "text" | "thinking" | "tool";
      stage?: string;
      role?: string;
      delta?: string;
      tool?: string;
    };
    if (
      ev.type === "stage" ||
      ev.type === "text" ||
      ev.type === "thinking" ||
      ev.type === "tool"
    ) {
      emitImplementationEvent(implementationId, { ...ev, type: ev.type });
    }
  });
}

async function recordMessageAndCheckpoint(params: {
  orgDb: ReturnType<typeof getOrganizationDatabase>;
  implementationId: string;
  jobId: string;
  role: "supervisor" | "planner" | "coder" | "reviewer";
  cycle: number;
  kind:
    | "plan"
    | "implementation"
    | "review"
    | "summary"
    | "error"
    | "status"
    | "task";
  content: string;
  metadata?: Record<string, unknown>;
  phase?: "supervisor" | "planner" | "coder" | "reviewer" | "snapshot";
  summary?: string;
  payload?: Record<string, unknown>;
  updateSql?: string;
  updateParams?: unknown[];
}) {
  return transaction(async (db) => {
    await appendImplementationMessage(db, {
      id: randomUUID(),
      implementationId: params.implementationId,
      role: params.role,
      cycle: params.cycle,
      kind: params.kind,
      content: params.content,
      metadata: params.metadata,
    });
    if (params.phase && params.summary) {
      await appendImplementationCheckpoint(db, {
        id: randomUUID(),
        implementationId: params.implementationId,
        jobId: params.jobId,
        cycle: params.cycle,
        phase: params.phase,
        status: "completed",
        summary: params.summary,
        payload: params.payload,
      });
    }
    if (params.updateSql) {
      return (
        await db.query<StoredImplementationRow>(
          params.updateSql,
          params.updateParams,
        )
      ).rows[0];
    }
    return undefined;
  }, params.orgDb);
}

async function applyStepOutcome(params: {
  orgDb: ReturnType<typeof getOrganizationDatabase>;
  job: ClaimedJob;
  repos: StoredImplementationRepoRow[];
  currentRow: StoredImplementationRow;
  diffSummary: string;
  output: Awaited<ReturnType<typeof executeImplStep>>;
}): Promise<{
  done: boolean;
  currentRow: StoredImplementationRow;
  diffSummary: string;
  nextRole: ImplementationRole;
  nextTask: string;
}> {
  const { orgDb, job, repos, output } = params;
  let { currentRow, diffSummary } = params;
  const updatedUsage = addUsage(currentRow.usage, output.usage);

  if (output.role === "planner") {
    await transaction(async (db) => {
      await appendImplementationMessage(db, {
        id: randomUUID(),
        implementationId: job.implementation_id,
        role: "planner",
        cycle: currentRow.cycle_count,
        kind: "plan",
        content: output.plan,
        metadata: { skillVersion: output.skillVersion },
      });
      await appendImplementationCheckpoint(db, {
        id: randomUUID(),
        implementationId: job.implementation_id,
        jobId: job.id,
        cycle: currentRow.cycle_count,
        phase: "planner",
        status: "completed",
        summary: "Piano tecnico aggiornato.",
      });
      currentRow = (
        await db.query<StoredImplementationRow>(
          `UPDATE forgia_implementation
           SET latest_plan = $2, usage = $3::jsonb, revision = revision + 1, updated_at = now()
           WHERE id = $1 RETURNING *`,
          [
            job.implementation_id,
            output.plan,
            updatedUsage ? JSON.stringify(updatedUsage) : null,
          ],
        )
      ).rows[0]!;
    }, orgDb);
    emitImplementationEvent(job.implementation_id, {
      type: "checkpoint",
      phase: "planner",
      cycle: currentRow.cycle_count,
      summary: "Piano tecnico aggiornato.",
    });
    return {
      done: false,
      currentRow,
      diffSummary,
      nextRole: "supervisor",
      nextTask:
        "Il planner ha consegnato il piano tecnico. Valutalo e assegna il lavoro al coder.",
    };
  }

  if (output.role === "coder") {
    diffSummary = await captureDiffSnapshots(orgDb, job, repos);
    await transaction(async (db) => {
      await appendImplementationMessage(db, {
        id: randomUUID(),
        implementationId: job.implementation_id,
        role: "coder",
        cycle: currentRow.cycle_count,
        kind: "implementation",
        content: [
          output.summary,
          ...(output.testsRun ? [`\nTest eseguiti:\n${output.testsRun}`] : []),
        ].join("\n"),
        metadata: { skillVersion: output.skillVersion },
      });
      await appendImplementationCheckpoint(db, {
        id: randomUUID(),
        implementationId: job.implementation_id,
        jobId: job.id,
        cycle: currentRow.cycle_count,
        phase: "coder",
        status: "completed",
        summary: "Modifiche implementate e diff aggiornato.",
      });
      currentRow = (
        await db.query<StoredImplementationRow>(
          `UPDATE forgia_implementation
           SET latest_summary = $2, usage = $3::jsonb, revision = revision + 1, updated_at = now()
           WHERE id = $1 RETURNING *`,
          [
            job.implementation_id,
            output.summary,
            updatedUsage ? JSON.stringify(updatedUsage) : null,
          ],
        )
      ).rows[0]!;
    }, orgDb);
    emitImplementationEvent(job.implementation_id, {
      type: "checkpoint",
      phase: "coder",
      cycle: currentRow.cycle_count,
      summary: "Modifiche applicate e diff aggiornato.",
    });
    return {
      done: false,
      currentRow,
      diffSummary,
      nextRole: "supervisor",
      nextTask:
        "Il coder ha completato le modifiche. Ispeziona il riepilogo e assegna la revisione critica al reviewer.",
    };
  }

  if (output.role === "reviewer") {
    const nextCycle = currentRow.cycle_count + 1;
    await transaction(async (db) => {
      await appendImplementationMessage(db, {
        id: randomUUID(),
        implementationId: job.implementation_id,
        role: "reviewer",
        cycle: nextCycle,
        kind: "review",
        content: output.review.summary,
        metadata: {
          verdict: output.review.verdict,
          criteriaMet: output.review.criteriaMet,
          findingsCount: output.review.findings.length,
          skillVersion: output.skillVersion,
        },
      });
      await appendImplementationCheckpoint(db, {
        id: randomUUID(),
        implementationId: job.implementation_id,
        jobId: job.id,
        cycle: nextCycle,
        phase: "reviewer",
        status: "completed",
        summary: `Revisione completata: ${output.review.verdict}`,
        payload: { verdict: output.review.verdict },
      });
      currentRow = (
        await db.query<StoredImplementationRow>(
          `UPDATE forgia_implementation
           SET latest_review = $2::jsonb, cycle_count = $3, usage = $4::jsonb,
               revision = revision + 1, updated_at = now()
           WHERE id = $1 RETURNING *`,
          [
            job.implementation_id,
            JSON.stringify(output.review),
            nextCycle,
            updatedUsage ? JSON.stringify(updatedUsage) : null,
          ],
        )
      ).rows[0]!;
    }, orgDb);
    emitImplementationEvent(job.implementation_id, {
      type: "checkpoint",
      phase: "reviewer",
      cycle: nextCycle,
      summary: `Revisione: ${output.review.verdict}`,
    });
    return {
      done: false,
      currentRow,
      diffSummary,
      nextRole: "supervisor",
      nextTask: `Il reviewer ha concluso il ciclo ${nextCycle}/${currentRow.max_review_cycles} con verdetto ${output.review.verdict}. Decidi se chiudere o richiedere correzioni.`,
    };
  }

  const decision = output.decision;
  await transaction(async (db) => {
    currentRow = (
      await db.query<StoredImplementationRow>(
        `UPDATE forgia_implementation
         SET usage = $2::jsonb, revision = revision + 1, updated_at = now()
         WHERE id = $1 RETURNING *`,
        [
          job.implementation_id,
          updatedUsage ? JSON.stringify(updatedUsage) : null,
        ],
      )
    ).rows[0]!;
  }, orgDb);

  const stopSupervisor = () => ({
    done: true as const,
    currentRow,
    diffSummary,
    nextRole: "supervisor" as const,
    nextTask: "",
  });

  if (decision.action === "complete") {
    diffSummary = await captureDiffSnapshots(orgDb, job, repos);
    if (await isCancelRequested(job)) {
      await finishJob(job, "cancelled", "cancelled");
      return stopSupervisor();
    }
    await recordMessageAndCheckpoint({
      orgDb,
      implementationId: job.implementation_id,
      jobId: job.id,
      role: "supervisor",
      cycle: currentRow.cycle_count,
      kind: "summary",
      content: decision.summary,
      phase: "snapshot",
      summary: "Implementazione pronta per revisione umana e conferma push.",
      updateSql: `UPDATE forgia_implementation
         SET state = 'ready_for_review', current_phase = 'awaiting_user',
             latest_summary = $2, last_error_code = NULL,
             workspace_expire_at = NULL, artifacts_expire_at = NULL,
             revision = revision + 1, updated_at = now()
         WHERE id = $1 AND state = 'running'`,
      updateParams: [job.implementation_id, decision.summary],
    });
    await finishJob(job, "completed");
    emitImplementationEvent(job.implementation_id, {
      type: "state",
      state: "ready_for_review",
      phase: "awaiting_user",
    });
    emitImplementationEvent(job.implementation_id, { type: "done" });
    return stopSupervisor();
  }

  if (decision.action === "fail") {
    await transaction(async (db) => {
      await appendImplementationMessage(db, {
        id: randomUUID(),
        implementationId: job.implementation_id,
        role: "supervisor",
        cycle: currentRow.cycle_count,
        kind: "error",
        content: decision.summary,
      });
      await db.query(
        `UPDATE forgia_implementation
         SET state = 'failed', current_phase = 'awaiting_user',
             latest_summary = $2, last_error_code = 'worker-failed',
             workspace_expire_at = NULL,
             artifacts_expire_at = CASE
               WHEN artifact_retention_unpushed_days > 0 THEN now() + make_interval(days => artifact_retention_unpushed_days)
               ELSE NULL
             END,
             revision = revision + 1, updated_at = now()
         WHERE id = $1 AND state = 'running'`,
        [job.implementation_id, decision.summary],
      );
    }, orgDb);
    await finishJob(job, "failed", "worker-failed");
    emitImplementationEvent(job.implementation_id, {
      type: "state",
      state: "failed",
      code: "worker-failed",
    });
    return stopSupervisor();
  }

  if (
    decision.targetRole === "coder" &&
    currentRow.cycle_count >= currentRow.max_review_cycles
  ) {
    diffSummary = await captureDiffSnapshots(orgDb, job, repos);
    await transaction(async (db) => {
      await appendImplementationMessage(db, {
        id: randomUUID(),
        implementationId: job.implementation_id,
        role: "supervisor",
        cycle: currentRow.cycle_count,
        kind: "status",
        content:
          "Raggiunto il numero massimo di cicli di revisione. Verifica diff e rilievi prima di approvare o inviare un follow-up.",
      });
      await db.query(
        `UPDATE forgia_implementation
         SET state = 'ready_for_review', current_phase = 'awaiting_user',
             last_error_code = 'max-cycles-reached',
             revision = revision + 1, updated_at = now()
         WHERE id = $1 AND state = 'running'`,
        [job.implementation_id],
      );
    }, orgDb);
    await finishJob(job, "completed", "max-cycles-reached");
    emitImplementationEvent(job.implementation_id, {
      type: "state",
      state: "ready_for_review",
      phase: "awaiting_user",
      code: "max-cycles-reached",
    });
    return stopSupervisor();
  }

  await recordMessageAndCheckpoint({
    orgDb,
    implementationId: job.implementation_id,
    jobId: job.id,
    role: "supervisor",
    cycle: currentRow.cycle_count,
    kind: "task",
    content: `[→ ${decision.targetRole}] ${decision.task}\n\nMotivazione: ${decision.rationale}`,
    metadata: { targetRole: decision.targetRole },
  });
  return {
    done: false,
    currentRow,
    diffSummary,
    nextRole: decision.targetRole,
    nextTask: decision.task,
  };
}

async function buildStepInput(params: {
  orgDb: ReturnType<typeof getOrganizationDatabase>;
  job: ClaimedJob;
  currentRow: StoredImplementationRow;
  repos: StoredImplementationRepoRow[];
  knowledge: {
    projectKnowledge: ImplStepInput["projectKnowledge"];
    organizationKnowledge: ImplStepInput["organizationKnowledge"];
  };
  stepId: string;
  role: ImplementationRole;
  task: string;
  diffSummary: string;
  stepTimeoutMs: number;
  remainingMs: number;
}): Promise<ImplStepInput> {
  const { orgDb, job, currentRow, repos, knowledge, role } = params;
  const { provider, model } = roleAiSelection(currentRow, role);
  const aiCreds = await acquireAi(currentRow.owner_id, provider, orgDb);
  const messages = (
    await orgDb.query<{
      role: ImplStepInput["context"]["history"][number]["role"];
      cycle: number;
      kind: string;
      content: string;
    }>(
      `SELECT role, cycle, kind, content
       FROM forgia_implementation_message
       WHERE implementation_id = $1
       ORDER BY seq DESC LIMIT 80`,
      [job.implementation_id],
    )
  ).rows.reverse();
  const userFollowups = messages
    .filter((m) => m.kind === "followup" || m.kind === "brief")
    .map((m) => m.content.slice(0, 12_000));
  return {
    stepId: params.stepId,
    implementationId: job.implementation_id,
    sessionKey: job.implementation_id,
    sessionEpoch: currentRow.runtime_session_epoch,
    role,
    cycle: currentRow.cycle_count,
    maxReviewCycles: currentRow.max_review_cycles,
    branchName: currentRow.branch_name,
    timeoutMs: Math.min(params.stepTimeoutMs, params.remainingMs),
    provider,
    model,
    ...(aiCreds.baseUrl ? { baseUrl: aiCreds.baseUrl } : {}),
    apiKey: aiCreds.apiKey,
    ...(aiCreds.credential ? { credential: aiCreds.credential } : {}),
    ticket: {
      id: currentRow.ticket_snapshot.id,
      title: currentRow.ticket_snapshot.title,
      description: currentRow.ticket_snapshot.description,
      status: currentRow.ticket_snapshot.status,
      ...(currentRow.ticket_snapshot.key
        ? { key: currentRow.ticket_snapshot.key }
        : {}),
      ...(currentRow.ticket_snapshot.comments?.length
        ? { comments: currentRow.ticket_snapshot.comments }
        : {}),
    },
    repositories: repos
      .filter((r) => !!r.repository_id)
      .map((repo) => {
        const snap = currentRow.ai_exclusion_policy.repositories.find(
          (item) => item.id === repo.repository_id,
        );
        return {
          id: repo.repository_id!,
          name: repo.repository_name,
          baseBranch: repo.base_branch,
          baseCommit: repo.base_commit,
          path: `${job.organization_id}/${job.project_id}/${job.implementation_id}/${repo.repository_id}`,
          rules: snap?.rules ?? [],
        };
      }),
    task: params.task,
    context: {
      ...(currentRow.latest_plan ? { latestPlan: currentRow.latest_plan } : {}),
      ...(currentRow.latest_review
        ? { latestReview: currentRow.latest_review }
        : {}),
      ...(params.diffSummary ? { diffSummary: params.diffSummary } : {}),
      userFollowups,
      history: messages,
    },
    projectKnowledge: knowledge.projectKnowledge,
    organizationKnowledge: knowledge.organizationKnowledge,
  };
}

async function cancelClaimedJob(
  orgDb: ReturnType<typeof getOrganizationDatabase>,
  job: ClaimedJob,
): Promise<void> {
  await orgDb.query(
    `UPDATE forgia_implementation
     SET state = 'cancelled',
         last_error_code = 'cancelled',
         workspace_expire_at = NULL,
         artifacts_expire_at = CASE
           WHEN artifact_retention_unpushed_days > 0 THEN now() + make_interval(days => artifact_retention_unpushed_days)
           ELSE NULL
         END,
         revision = revision + 1,
         updated_at = now()
     WHERE id = $1 AND state IN ('queued', 'running')`,
    [job.implementation_id],
  );
  await finishJob(job, "cancelled", "cancelled");
  emitImplementationEvent(job.implementation_id, {
    type: "state",
    state: "cancelled",
  });
}

async function executeClaimedJob(job: ClaimedJob): Promise<void> {
  const orgDb = getOrganizationDatabase(job.organization_id, job.schema_name);
  const cfg = getConfig().implementation;
  const heartbeat = setInterval(() => {
    void getRootDatabase()
      .query(
        `UPDATE public.forgia_implementation_job
         SET heartbeat_at = now(),
             lease_expires_at = now() + make_interval(secs => $3),
             updated_at = now()
         WHERE id = $1 AND lease_token = $2 AND state = 'running'`,
        [job.id, job.lease_token, LEASE_SECONDS],
      )
      .catch(() => undefined);
  }, HEARTBEAT_INTERVAL_MS);
  heartbeat.unref();

  try {
    if (await isCancelRequested(job)) {
      await cancelClaimedJob(orgDb, job);
      return;
    }
    const initial = await transaction(async (db) => {
      const row = (
        await db.query<StoredImplementationRow>(
          "SELECT * FROM forgia_implementation WHERE id = $1 AND project_id = $2 FOR UPDATE",
          [job.implementation_id, job.project_id],
        )
      ).rows[0];
      if (!row || row.state !== "queued") return null;
      const repos = (
        await db.query<StoredImplementationRepoRow>(
          "SELECT * FROM forgia_implementation_repo WHERE implementation_id = $1 ORDER BY lower(repository_name), id",
          [job.implementation_id],
        )
      ).rows;
      const updated = await db.query(
        "UPDATE forgia_implementation SET state = 'running', last_error_code = NULL, revision = revision + 1, updated_at = now() WHERE id = $1 AND state = 'queued'",
        [job.implementation_id],
      );
      if (!updated.rowCount) return null;
      const knowledge = await loadKnowledgeEntries(
        db,
        job.organization_id,
        job.project_id,
        row.use_project_knowledge,
        row.use_organization_knowledge,
      );
      return { row, repos, knowledge };
    }, orgDb);

    if (!initial) {
      await finishJob(job, "cancelled", "cancelled");
      return;
    }

    // Verify all workspaces exist before running agents.
    for (const repo of initial.repos) {
      if (!repo.repository_id) continue;
      const wsDir = implementationWorkspacePath(
        job.organization_id,
        job.project_id,
        job.implementation_id,
        repo.repository_id,
      );
      if (!(await workspaceExists(wsDir))) {
        await orgDb.query(
          `UPDATE forgia_implementation
           SET state = 'failed', workspace_status = 'cleaned',
               last_error_code = 'workspace-missing', revision = revision + 1, updated_at = now()
           WHERE id = $1 AND state = 'running'`,
          [job.implementation_id],
        );
        await finishJob(job, "failed", "workspace-missing");
        return;
      }
    }

    emitImplementationEvent(job.implementation_id, {
      type: "state",
      state: "running",
      phase: initial.row.current_phase,
    });

    let currentRow = initial.row;
    let diffSummary = await captureDiffSnapshots(orgDb, job, initial.repos);
    let nextRole: ImplementationRole = "supervisor";
    let nextTask =
      "Analizza lo stato corrente (ticket, follow-up, piano, diff e ultima revisione) e decidi il prossimo passo gerarchico.";
    const maxSupervisorSteps = Math.max(
      4,
      currentRow.max_review_cycles * 4 + 4,
    );

    for (let stepIdx = 0; stepIdx < maxSupervisorSteps; stepIdx++) {
      if (await isCancelRequested(job)) {
        await cancelClaimedJob(orgDb, job);
        return;
      }
      if (Date.now() >= job.deadline_at.getTime()) {
        await orgDb.query(
          `UPDATE forgia_implementation
           SET state = 'paused', last_error_code = 'runtime-timeout',
               revision = revision + 1, updated_at = now()
           WHERE id = $1 AND state = 'running'`,
          [job.implementation_id],
        );
        await finishJob(job, "failed", "runtime-timeout");
        emitImplementationEvent(job.implementation_id, {
          type: "state",
          state: "paused",
        });
        return;
      }

      const stepId = randomUUID();
      activeStepsByImpl.set(job.implementation_id, stepId);
      const remainingMs = Math.max(
        5000,
        job.deadline_at.getTime() - Date.now(),
      );
      const stepInput = await buildStepInput({
        orgDb,
        job,
        currentRow,
        repos: initial.repos,
        knowledge: initial.knowledge,
        stepId,
        role: nextRole,
        task: nextTask,
        diffSummary,
        stepTimeoutMs: cfg.stepTimeoutMs,
        remainingMs,
      });

      await transaction(async (db) => {
        await db.query(
          "UPDATE forgia_implementation SET current_phase = $2, updated_at = now() WHERE id = $1",
          [job.implementation_id, nextRole],
        );
        await appendImplementationCheckpoint(db, {
          id: randomUUID(),
          implementationId: job.implementation_id,
          jobId: job.id,
          cycle: currentRow.cycle_count,
          phase: nextRole,
          status: "started",
          summary: `Avvio agente ${nextRole} (ciclo ${currentRow.cycle_count})`,
        });
      }, orgDb);
      emitImplementationEvent(job.implementation_id, {
        type: "stage",
        stage: "starting",
        role: nextRole,
        cycle: currentRow.cycle_count,
      });

      const controller = new AbortController();
      const abortTimer = setTimeout(
        () => controller.abort(),
        Math.min(cfg.stepTimeoutMs, remainingMs),
      );
      const streamRelay = relayStepStream(
        job.implementation_id,
        stepId,
        controller.signal,
      ).catch(() => undefined);
      let output;
      try {
        output = await executeImplStep(stepInput, controller.signal);
      } finally {
        controller.abort();
        clearTimeout(abortTimer);
        await streamRelay;
        activeStepsByImpl.delete(job.implementation_id);
      }

      const applied = await applyStepOutcome({
        orgDb,
        job,
        repos: initial.repos,
        currentRow,
        diffSummary,
        output,
      });
      currentRow = applied.currentRow;
      diffSummary = applied.diffSummary;
      if (applied.done) return;
      nextRole = applied.nextRole;
      nextTask = applied.nextTask;
    }

    // Safety cap reached on supervisor steps.
    diffSummary = await captureDiffSnapshots(orgDb, job, initial.repos);
    await orgDb.query(
      `UPDATE forgia_implementation
       SET state = 'ready_for_review', current_phase = 'awaiting_user',
           last_error_code = 'max-cycles-reached', revision = revision + 1, updated_at = now()
       WHERE id = $1 AND state = 'running'`,
      [job.implementation_id],
    );
    await finishJob(job, "completed", "max-cycles-reached");
    emitImplementationEvent(job.implementation_id, {
      type: "state",
      state: "ready_for_review",
      phase: "awaiting_user",
    });
  } catch (error) {
    const code =
      error instanceof ImplRuntimeError
        ? error.code
        : error instanceof Error &&
            (error as { statusCode?: number }).statusCode === 409
          ? "provider-auth"
          : "worker-failed";
    const isCancelled = await isCancelRequested(job).catch(() => false);
    if (isCancelled) {
      await finishJob(job, "cancelled", "cancelled");
      return;
    }
    recordDiagnostic({
      source: "server",
      kind: "handled",
      referenceId: job.implementation_id,
      event: "impl-job-failed",
      category: code,
      summary: `Job implementazione interrotto (${code})`,
      operation: {
        area: "ai",
        name: "implementation.job",
        targetType: "implementation",
        targetId: job.implementation_id,
      },
      organizationId: job.organization_id,
      error,
    });
    await transaction(async (db) => {
      await db.query(
        `UPDATE forgia_implementation
         SET state = 'paused', last_error_code = $2,
             revision = revision + 1, updated_at = now()
         WHERE id = $1 AND state = 'running'`,
        [job.implementation_id, code],
      );
      await appendImplementationCheckpoint(db, {
        id: randomUUID(),
        implementationId: job.implementation_id,
        jobId: job.id,
        cycle: 0,
        phase: "supervisor",
        status: "failed",
        summary: `Interrotto (${code}). Riprendibile dal checkpoint precedente.`,
        payload: { errorCode: code },
      });
    }, orgDb).catch(() => undefined);
    await finishJob(job, "failed", code);
    emitImplementationEvent(job.implementation_id, {
      type: "error",
      code,
    });
  } finally {
    clearInterval(heartbeat);
    activeStepsByImpl.delete(job.implementation_id);
  }
}

async function pumpScheduler(): Promise<void> {
  if (pumping) return;
  pumping = true;
  try {
    await recoverExpiredLeases();
    await recoverStaleImplementations();
    while (activeJobs.size < getConfig().implementation.workers) {
      const job = await claimNextFairJob();
      if (!job) break;
      activeJobs.add(job.id);
      void executeClaimedJob(job).finally(() => {
        activeJobs.delete(job.id);
        kickImplementationScheduler();
      });
    }
  } catch (error) {
    recordDiagnostic({
      source: "server",
      kind: "handled",
      event: "impl-scheduler-tick-failed",
      operation: { area: "ai", name: "implementation.scheduler" },
      error,
      organizationId: null,
    });
  } finally {
    pumping = false;
  }
}

export function kickImplementationScheduler(): void {
  if (!getConfig().implementation.schedulerEnabled) return;
  queueMicrotask(() => {
    void pumpScheduler();
  });
}

export function startImplementationScheduler(): void {
  if (!getConfig().implementation.schedulerEnabled || schedulerTimer) return;
  schedulerTimer = setInterval(() => {
    void pumpScheduler();
  }, POLL_INTERVAL_MS);
  schedulerTimer.unref();
  void pumpScheduler();
}

export function stopImplementationScheduler(): void {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = undefined;
  }
}
