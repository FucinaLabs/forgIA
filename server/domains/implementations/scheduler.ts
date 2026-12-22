import { remoteExecution } from "../runners/remote";
import { timing } from "../runners/config";
import { availableRunners, composeRunnerId } from "./placement";
import type { RunnerCapacity } from "../../../shared/schemas/execution";
import { settlePublication } from "./publication-state";
import { projectAudit } from "../projects/policy";
import { randomUUID } from "node:crypto";
import { forgetGitTokens, localSchedulerId } from "./preparation-secrets";
import { prepareRepositories } from "./preparation";
import { localExecution } from "./local-execution";
import {
  scopeOf,
  workspaceRef,
  type ImplementationExecutor,
  type WorkspaceExecutor,
} from "./execution";
import { dispatchStep, retireVersions } from "./execution-step";
import type { StepIntent } from "../../../shared/schemas/execution";
import { reclaimPreparations } from "./preparation-cleanup";
import type pg from "pg";
import { getConfig } from "../../lib/config";
import { recoveryTargets, runPeriodic } from "../../lib/periodic";
import {
  getSchedulerOrganization,
  getSchedulerDatabase,
  transaction,
} from "../../lib/database";
import { listEnabledOrganizationKnowledge } from "../organizations/knowledge";
import { listEnabledProjectKnowledge } from "../projects/knowledge";
import { recordDiagnostic } from "../audit/diagnostics";
import type {
  ImplStepOutput,
  ImplementationRole,
} from "../../../shared/schemas/implementations";
import {
  LeaseInterrupted,
  withJobLease,
  acknowledgeCancellation,
  leaseSeconds,
  type JobLease,
} from "./lease";
import { AccessRevoked, type ExecutionAccess } from "./execution-access";
import { watchLease } from "./lease-watch";
import { recoverExpiredLeases } from "./lease-recovery";
export { recoverExpiredLeases };
import {
  captureDiffSnapshots,
  verifyCompletion,
  lockReviewEvidence,
} from "./review";
import { emitImplementationEvent } from "./events";
import { ImplRuntimeError } from "./transport";
import {
  appendImplementationCheckpoint,
  appendImplementationMessage,
  roleAiSelection,
  type StoredImplementationRepoRow,
  type StoredImplementationRow,
} from "./store";

const POLL_INTERVAL_MS = 2_500;

const activeJobs = new Set<string>();
let schedulerTimer: ReturnType<typeof setInterval> | undefined;
let pumping = false;

interface ClaimedJob extends JobLease {
  runner_id: string;
  kind: "initial" | "followup" | "resume";
  deadline_at: Date;
  attempts: number;
  max_attempts: number;
  resume_from_seq: number;
  schema_name: string;
  database_key: string;
}

let lastStaleSweepAt = 0;

const stalePushCondition =
  "i.state='pushing' AND i.updated_at < now() - interval '15 minutes'";
function orphanCondition(parameter: number) {
  return `i.state='queued' AND i.updated_at < now() - interval '2 minutes'
    AND NOT EXISTS (SELECT 1 FROM public.forgia_implementation_job j
      WHERE j.organization_id=$${parameter} AND j.implementation_id=i.id
        AND j.state IN ('queued','running'))`;
}

async function recoverStalePushes(db: pg.PoolClient) {
  const { rows } = await db.query<{
    id: string;
    project_id: string;
    pending: boolean;
    pending_repo_id: string | null;
  }>(
    `SELECT id,project_id,pending_push IS NOT NULL AS pending,pending_push->>'repositoryId' AS pending_repo_id
FROM forgia_implementation i WHERE ${stalePushCondition} FOR UPDATE SKIP LOCKED`,
  );
  const events = [];
  for (const { id, project_id, pending, pending_repo_id } of rows) {
    if (pending) {
      await db.query(
        `UPDATE forgia_implementation SET state='uncertain', last_error_code='git-push-uncertain',
revision=revision+1,updated_at=now() WHERE id=$1`,
        [id],
      );
      await db.query(
        `UPDATE forgia_implementation_repo SET push_state='uncertain',last_error_code='git-push-uncertain'
WHERE implementation_id=$1 AND (repository_id::text=$2 OR push_state='pushing')`,
        [id, pending_repo_id],
      );
      events.push({ id, state: "uncertain", code: "git-push-uncertain" });
      continue;
    }
    await db.query(
      `UPDATE forgia_implementation_repo SET push_state='failed',last_error_code='git-push-failed'
WHERE implementation_id=$1 AND push_state='pushing'`,
      [id],
    );
    if (await settlePublication(db, id, project_id, "git-push-failed")) {
      await projectAudit(
        db,
        null,
        "project.implementation.push.completed",
        project_id,
        { implementationId: id },
      );
      events.push({ id, state: "pushed", code: undefined });
    } else
      events.push({ id, state: "ready_for_review", code: "git-push-failed" });
  }
  return events;
}

export async function recoverStaleImplementations(
  force = false,
): Promise<void> {
  const now = Date.now();
  if (!force && now - lastStaleSweepAt < 60_000) return;
  lastStaleSweepAt = now;
  const root = getSchedulerDatabase();
  await runPeriodic(
    root,
    "recovery",
    async () => recoverCandidates(root),
    force,
  );
}
async function recoverCandidates(root: pg.Pool) {
  const candidates = await recoveryTargets(root);
  for (const org of candidates) {
    try {
      const orgDb = getSchedulerOrganization(
        org.id,
        org.schema_name,
        org.database_key,
      );
      const stalePush = await transaction(recoverStalePushes, orgDb);
      for (const row of stalePush) {
        emitImplementationEvent(org.id, row.id, {
          type: "state",
          state: row.state,
          code: row.code,
        });
      }
      const queuedRows = (
        await orgDb.query<{ id: string; cycle_count: number }>(
          `SELECT id, cycle_count FROM forgia_implementation i
           WHERE ${orphanCondition(1)} LIMIT 64`,
          [org.id],
        )
      ).rows;
      for (const q of queuedRows) {
        const paused = await transaction(async (db) => {
          const stale = await db.query(
            "SELECT id FROM forgia_implementation WHERE id=$1 AND state='queued' AND updated_at < now()-interval '2 minutes' FOR UPDATE",
            [q.id],
          );
          if (!stale.rowCount) return false;
          const active = await db.query(
            "SELECT id FROM public.forgia_implementation_job WHERE organization_id=$1 AND implementation_id=$2 AND state IN ('queued','running') LIMIT 1",
            [org.id, q.id],
          );
          if (active.rowCount) return false;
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
          emitImplementationEvent(org.id, q.id, {
            type: "state",
            state: "paused",
            code: "worker-failed",
          });
        }
      }
    } catch (error) {
      schedulerFailure(error);
    }
  }
}

export async function claimNextFairJob(
  offers?: readonly RunnerCapacity[],
): Promise<ClaimedJob | null> {
  const cfg = getConfig().implementation;
  if (activeJobs.size >= cfg.workers) return null;
  const targets =
    offers === undefined
      ? [{ id: composeRunnerId, organization: null, capacity: cfg.workers }]
      : availableRunners(offers, "implementation");
  if (!targets.length) return null;
  const root = getSchedulerDatabase();
  const leaseToken = randomUUID();
  return transaction(async (db) => {
    // SKIP LOCKED protects a single candidate, not the aggregate budgets.
    // Count in a fresh statement after gaining the installation-wide lock.
    await db.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
    const lock = await db.query<{ acquired: boolean }>(
      "SELECT pg_try_advisory_xact_lock(50481504) AS acquired",
    );
    if (!lock.rows[0]?.acquired) return null;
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
         ), project_load AS (
           SELECT organization_id, project_id, count(*)::int AS cnt
           FROM public.forgia_implementation_job
           WHERE state = 'running'
           GROUP BY organization_id, project_id
         ), runner_load AS (
           SELECT runner_id, count(*)::int AS busy
           FROM public.forgia_implementation_job WHERE state='running' GROUP BY runner_id
         ), offers AS (
           SELECT * FROM jsonb_to_recordset($8::jsonb) AS local_offer(id uuid,organization uuid,capacity int)
           UNION ALL
           SELECT r.id,b.organization_id,r.implementation FROM public.forgia_runner r
           JOIN public.forgia_runner_binding b ON r.id=b.runner_id
           WHERE $9::boolean AND b.enabled AND b.live_until>clock_timestamp()
           AND (r.organization_id=b.organization_id OR (r.organization_id IS NULL AND $10))
           AND r.version=1 AND r.available AND NOT r.draining AND r.revoked_at IS NULL AND r.expires_at>clock_timestamp()
         ), slots AS MATERIALIZED (
           SELECT offer.*, coalesce(load.busy,0) AS busy
           FROM offers offer
           LEFT JOIN runner_load load ON load.runner_id=offer.id
           WHERE coalesce(load.busy,0)<offer.capacity
         ), candidate AS (
           SELECT j.id, selected.id AS target
           FROM public.forgia_implementation_job j
           CROSS JOIN LATERAL (
             SELECT s.id FROM slots s
             WHERE (s.organization IS NULL OR s.organization=j.organization_id) AND NOT ($9 AND NOT $10 AND s.organization IS NULL)
               AND (j.runner_id IS NULL OR s.id=j.runner_id)
               AND (s.organization IS NOT NULL OR j.runner_id IS NOT NULL OR NOT EXISTS(
                 SELECT 1 FROM public.forgia_runner_binding b WHERE b.organization_id=j.organization_id ))
             ORDER BY s.busy::numeric/s.capacity, hashtext(j.id::text || s.id::text), s.id LIMIT 1
           ) selected
           LEFT JOIN org_load ol ON ol.organization_id = j.organization_id
           LEFT JOIN user_load ul ON ul.organization_id = j.organization_id AND ul.owner_id = j.owner_id
           LEFT JOIN project_load pl ON pl.organization_id = j.organization_id AND pl.project_id = j.project_id
           WHERE j.state = 'queued' AND EXISTS (SELECT 1 FROM public.forgia_serving_organization s WHERE s.id=j.organization_id)
             AND j.cancel_requested = false
             AND (j.worker_id IS NULL OR j.worker_id=$3 OR j.created_at<now()-interval '30 seconds')
             AND (j.retry_after IS NULL OR j.retry_after <= now())
             AND (SELECT count(*) FROM public.forgia_implementation_job r WHERE r.state='running'
               AND (r.lease_expires_at>now() OR EXISTS (SELECT 1 FROM public.forgia_serving_organization s WHERE s.id=r.organization_id))) < $6
             AND coalesce(ol.cnt, 0) < $1
             AND coalesce(ul.cnt, 0) < $2
             AND coalesce(pl.cnt, 0) < $7
           ORDER BY coalesce(ol.cnt, 0) ASC,
                    coalesce(ul.cnt, 0) ASC,
                    j.priority DESC,
                    j.created_at ASC, j.id ASC
           LIMIT 1
           FOR UPDATE OF j SKIP LOCKED
         )
         UPDATE public.forgia_implementation_job j
         SET state = 'running',
             worker_id = $3, runner_id = c.target,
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
         FROM candidate c, public.forgia_serving_organization o
         WHERE j.id = c.id AND o.id = j.organization_id
         RETURNING j.id, j.organization_id, j.project_id, j.implementation_id, j.owner_id,
                   j.kind, j.lease_token, j.deadline_at, j.attempts, j.max_attempts,
                   j.resume_from_seq,j.runner_id, o.schema_name,o.database_key`,
        [
          cfg.maxConcurrentPerOrg,
          cfg.maxConcurrentPerUser,
          localSchedulerId,
          leaseToken,
          leaseSeconds,
          cfg.workers,
          cfg.maxConcurrentPerProject,
          JSON.stringify(targets),
          offers === undefined && timing.mode !== "off",
          timing.mode === "self-hosted",
        ],
      )
    ).rows[0];
    return row ?? null;
  }, root);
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

async function applyStepOutcome(params: {
  orgDb: ReturnType<typeof getSchedulerOrganization>;
  job: ClaimedJob;
  repos: StoredImplementationRepoRow[];
  currentRow: StoredImplementationRow;
  diffSummary: string;
  output: ImplStepOutput;
  workspace: WorkspaceExecutor;
  candidate?: StoredImplementationRepoRow[];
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
    await withJobLease(orgDb, job, async (db) => {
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
    });
    emitImplementationEvent(job.organization_id, job.implementation_id, {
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
    const candidate = params.candidate;
    if (!candidate) throw Error("workspace-result-missing");
    diffSummary = await captureDiffSnapshots(
      orgDb,
      job,
      candidate,
      currentRow.ai_exclusion_policy,
      async (db) => {
        await appendImplementationMessage(db, {
          id: randomUUID(),
          implementationId: job.implementation_id,
          role: "coder",
          cycle: currentRow.cycle_count,
          kind: "implementation",
          content: [
            output.summary,
            ...(output.testsRun
              ? [`\nTest eseguiti:\n${output.testsRun}`]
              : []),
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
           SET latest_summary = $2, latest_review = NULL, usage = $3::jsonb, revision = revision + 1, updated_at = now()
           WHERE id = $1 RETURNING *`,
            [
              job.implementation_id,
              output.summary,
              updatedUsage ? JSON.stringify(updatedUsage) : null,
            ],
          )
        ).rows[0]!;
      },
      repos,
      params.workspace,
    );
    const previous = repos.splice(0, repos.length, ...candidate);
    await retireVersions(job, previous, params.workspace).catch(
      schedulerFailure,
    );
    emitImplementationEvent(job.organization_id, job.implementation_id, {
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
    await withJobLease(orgDb, job, async (db) => {
      const repositories = await lockReviewEvidence(
        db,
        job.implementation_id,
        repos,
      );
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
        payload: { verdict: output.review.verdict, repositories },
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
    });
    emitImplementationEvent(job.organization_id, job.implementation_id, {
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
  const capped =
    decision.action === "delegate" &&
    decision.targetRole === "coder" &&
    currentRow.cycle_count >= currentRow.max_review_cycles;
  const finish =
    decision.action === "fail"
      ? { state: "failed" as const, code: "worker-failed" }
      : decision.action === "complete" || capped
        ? {
            state: "completed" as const,
            code: capped ? "max-cycles-reached" : undefined,
          }
        : undefined;
  if (finish?.state === "completed")
    await verifyCompletion(orgDb, job, repos, params.workspace);
  currentRow = await withJobLease(
    orgDb,
    job,
    async (db) => {
      const summary = decision.action === "delegate" ? null : decision.summary;
      const message =
        decision.action === "delegate"
          ? capped
            ? "Raggiunto il numero massimo di cicli di revisione. Verifica diff e rilievi prima di approvare o inviare un follow-up."
            : `[→ ${decision.targetRole}] ${decision.task}\n\nMotivazione: ${decision.rationale}`
          : decision.summary;
      await appendImplementationMessage(db, {
        id: randomUUID(),
        implementationId: job.implementation_id,
        role: "supervisor",
        cycle: currentRow.cycle_count,
        kind:
          decision.action === "complete"
            ? "summary"
            : decision.action === "fail"
              ? "error"
              : capped
                ? "status"
                : "task",
        content: message,
        metadata:
          decision.action === "delegate" && !capped
            ? { targetRole: decision.targetRole }
            : undefined,
      });
      if (decision.action === "complete")
        await appendImplementationCheckpoint(db, {
          id: randomUUID(),
          implementationId: job.implementation_id,
          jobId: job.id,
          cycle: currentRow.cycle_count,
          phase: "snapshot",
          status: "completed",
          summary:
            "Implementazione pronta per revisione umana e conferma push.",
        });
      const updated = await db.query<StoredImplementationRow>(
        `UPDATE forgia_implementation SET usage=$2,latest_summary=COALESCE($3,latest_summary),
        state=$4,current_phase=CASE WHEN $4='running' THEN current_phase ELSE 'awaiting_user' END,
        last_error_code=$5, workspace_expire_at=NULL,artifacts_expire_at=CASE
          WHEN $4='failed' AND artifact_retention_unpushed_days>0
          THEN now()+make_interval(days=>artifact_retention_unpushed_days) END,
        revision=revision+1,updated_at=now() WHERE id=$1 RETURNING *`,
        [
          job.implementation_id,
          updatedUsage ? JSON.stringify(updatedUsage) : null,
          summary,
          finish
            ? finish.state === "failed"
              ? "failed"
              : "ready_for_review"
            : "running",
          finish?.code ?? null,
        ],
      );
      return updated.rows[0]!;
    },
    { finish },
  );
  if (decision.action !== "delegate" || capped) {
    emitImplementationEvent(job.organization_id, job.implementation_id, {
      type: "state",
      state: currentRow.state,
      phase: "awaiting_user",
      code: finish?.code,
    });
    if (decision.action === "complete")
      emitImplementationEvent(job.organization_id, job.implementation_id, {
        type: "done",
      });
    return {
      done: true,
      currentRow,
      diffSummary,
      nextRole: "supervisor",
      nextTask: "",
    };
  }
  return {
    done: false,
    currentRow,
    diffSummary,
    nextRole: decision.targetRole,
    nextTask: decision.task,
  };
}

async function buildStepInput(params: {
  orgDb: ReturnType<typeof getSchedulerOrganization>;
  job: ClaimedJob;
  currentRow: StoredImplementationRow;
  repos: StoredImplementationRepoRow[];
  knowledge: {
    projectKnowledge: StepIntent["projectKnowledge"];
    organizationKnowledge: StepIntent["organizationKnowledge"];
  };
  stepId: string;
  role: ImplementationRole;
  task: string;
  diffSummary: string;
  stepTimeoutMs: number;
  remainingMs: number;
}): Promise<StepIntent> {
  const { orgDb, job, currentRow, repos, knowledge, role } = params;
  const { provider, model } = roleAiSelection(currentRow, role);
  const messages = (
    await orgDb.query<{
      role: StepIntent["context"]["history"][number]["role"];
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
    assignment: {
      version: 1,
      ...scopeOf(job),
      runnerId: job.runner_id,
      jobId: job.id,
      attempt: job.attempts,
      deadlineAt: job.deadline_at.toISOString(),
    },
    sessionEpoch: currentRow.runtime_session_epoch,
    role,
    cycle: currentRow.cycle_count,
    maxReviewCycles: currentRow.max_review_cycles,
    branchName: currentRow.branch_name,
    timeoutMs: Math.min(params.stepTimeoutMs, params.remainingMs),
    provider,
    model,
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
          resourceId: repo.workspace_resource ?? null,
          generation: repo.workspace_generation,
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

export async function executeClaimedJob(
  claim: ClaimedJob,
  independent?: ImplementationExecutor,
): Promise<void> {
  const orgDb = getSchedulerOrganization(
    claim.organization_id,
    claim.schema_name,
    claim.database_key,
  );
  const cfg = getConfig().implementation;
  const access: ExecutionAccess = { pool: orgDb };
  const watch = watchLease({ ...claim, access }, claim.deadline_at);
  const job = { ...claim, access, signal: watch.signal };
  access.managed = !independent && job.runner_id !== composeRunnerId;
  const executor =
    independent ??
    (access.managed ? remoteExecution(orgDb, job) : localExecution(orgDb, job));
  access.rules = (ref) => executor.rules(ref);
  let started = false;
  let preparing = false;
  try {
    if (executor.runnerId !== job.runner_id) throw new AccessRevoked();
    preparing = await withJobLease(
      orgDb,
      job,
      async (db, row) => {
        await db.query(
          `UPDATE forgia_implementation SET state='running', workspace_runner_id=$2,
        runtime_session_epoch=runtime_session_epoch+1,latest_review=NULL,last_error_code=NULL,
        prepared_repositories=CASE WHEN current_phase='prepare' THEN 0 ELSE prepared_repositories END,
        revision=revision+1,updated_at=now() WHERE id=$1`,
          [row.id, job.runner_id],
        );
        return row.current_phase === "prepare";
      },
      { initial: true },
    );
    started = true;
    if (preparing) {
      emitImplementationEvent(job.organization_id, job.implementation_id, {
        type: "state",
        state: "running",
        phase: "prepare",
      });
      await prepareRepositories(orgDb, job, executor.preparation);
      preparing = false;
      forgetGitTokens(job.id);
    }
    const initial = await withJobLease(orgDb, job, async (db, row) => {
      const repos = (
        await db.query<StoredImplementationRepoRow>(
          "SELECT * FROM forgia_implementation_repo WHERE implementation_id = $1 AND push_state <> 'pushed' ORDER BY lower(repository_name), id",
          [job.implementation_id],
        )
      ).rows;
      if (
        row.current_phase === "prepare" ||
        repos.some((repo) => !repo.base_commit)
      )
        throw new AccessRevoked();
      const knowledge = {
        projectKnowledge: row.use_project_knowledge
          ? await listEnabledProjectKnowledge(db, job.project_id)
          : undefined,
        organizationKnowledge: row.use_organization_knowledge
          ? await listEnabledOrganizationKnowledge(db)
          : undefined,
      };
      return { row, repos, knowledge };
    });

    // Verify all workspaces exist before running agents.
    for (const repo of initial.repos) {
      if (!repo.repository_id) continue;
      if (
        !(await executor.workspace.exists(workspaceRef(scopeOf(job), repo)))
      ) {
        await withJobLease(
          orgDb,
          job,
          (db) =>
            db.query(
              `UPDATE forgia_implementation
           SET state = 'failed', workspace_status = 'cleaned',
               last_error_code = 'workspace-missing', revision = revision + 1, updated_at = now()
           WHERE id = $1 AND state = 'running'`,
              [job.implementation_id],
            ),
          { finish: { state: "failed", code: "workspace-missing" } },
        );
        return;
      }
    }

    emitImplementationEvent(job.organization_id, job.implementation_id, {
      type: "state",
      state: "running",
      phase: initial.row.current_phase,
    });

    let currentRow = initial.row;
    let diffSummary = await captureDiffSnapshots(
      orgDb,
      job,
      initial.repos,
      currentRow.ai_exclusion_policy,
      undefined,
      initial.repos,
      executor.workspace,
    );
    let nextRole: ImplementationRole = "supervisor";
    let nextTask =
      "Analizza lo stato corrente (ticket, follow-up, piano, diff e ultima revisione) e decidi il prossimo passo gerarchico.";
    const maxSupervisorSteps = Math.max(
      4,
      currentRow.max_review_cycles * 4 + 4,
    );

    for (let stepIdx = 0; stepIdx < maxSupervisorSteps; stepIdx++) {
      job.signal.throwIfAborted();
      const stepId = randomUUID();
      const remainingMs = Math.max(
        5000,
        job.deadline_at.getTime() - Date.now(),
      );
      access.provider = roleAiSelection(currentRow, nextRole).provider;
      await withJobLease(orgDb, job, async () => undefined);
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

      const { output, candidate } = await dispatchStep(
        orgDb,
        job,
        initial.repos,
        stepInput,
        executor,
        schedulerFailure,
      );
      const applied = await applyStepOutcome({
        workspace: executor.workspace,
        orgDb,
        job,
        repos: initial.repos,
        currentRow,
        diffSummary,
        output,
        candidate,
      });
      currentRow = applied.currentRow;
      diffSummary = applied.diffSummary;
      if (applied.done) return;
      nextRole = applied.nextRole;
      nextTask = applied.nextTask;
    }

    // Safety cap reached on supervisor steps.
    await verifyCompletion(orgDb, job, initial.repos, executor.workspace);
    await withJobLease(
      orgDb,
      job,
      (db) =>
        db.query(
          `UPDATE forgia_implementation
       SET state = 'ready_for_review', current_phase = 'awaiting_user',
           last_error_code = 'max-cycles-reached', revision = revision + 1, updated_at = now()
       WHERE id = $1`,
          [job.implementation_id],
        ),
      { finish: { state: "completed", code: "max-cycles-reached" } },
    );
    emitImplementationEvent(job.organization_id, job.implementation_id, {
      type: "state",
      state: "ready_for_review",
      phase: "awaiting_user",
    });
  } catch (error) {
    const cause = job.signal.aborted ? job.signal.reason : error;
    watch.stop();
    try {
      await interruptAttempt(orgDb, claim, cause, started);
    } catch (interruption) {
      if (
        interruption instanceof LeaseInterrupted &&
        interruption.reason === "cancelled"
      ) {
        await acknowledgeCancellation(claim);
      } else if (!(interruption instanceof LeaseInterrupted))
        throw interruption;
    }
  } finally {
    watch.stop();
    if (preparing && executor.preparation.discard)
      await reclaimPreparations(
        orgDb,
        job.organization_id,
        job.lease_token,
        executor.preparation.discard,
        executor.runnerId,
      );
  }
}

async function interruptAttempt(
  orgDb: pg.Pool,
  job: ClaimedJob,
  error: unknown,
  started: boolean,
) {
  if (error instanceof LeaseInterrupted) {
    if (error.reason === "cancelled") return acknowledgeCancellation(job);
    if (error.reason === "lease-expired" || error.reason === "lease-lost")
      return;
  }
  const code =
    error instanceof AccessRevoked
      ? "access-revoked"
      : error instanceof LeaseInterrupted
        ? error.reason
        : error instanceof ImplRuntimeError
          ? error.code
          : error instanceof Error &&
              (error as { statusCode?: number }).statusCode === 409
            ? "provider-auth"
            : "worker-failed";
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
  if (code === "database-unavailable") return;
  await withJobLease(
    orgDb,
    job,
    async (db, row) => {
      await db.query(
        `UPDATE forgia_implementation SET state='paused',last_error_code=$2,latest_review=CASE WHEN $2='review-invalid' THEN NULL ELSE latest_review END,
      revision=revision+1,updated_at=now() WHERE id=$1`,
        [job.implementation_id, code],
      );
      await appendImplementationCheckpoint(db, {
        id: randomUUID(),
        implementationId: job.implementation_id,
        jobId: job.id,
        cycle: row.cycle_count,
        phase: row.current_phase === "prepare" ? "prepare" : "supervisor",
        status: "failed",
        summary: `Interrotto (${code}). Riprendibile dal checkpoint precedente.`,
        payload: { errorCode: code },
      });
    },
    { initial: !started, finish: { state: "failed", code } },
  );
  forgetGitTokens(job.id);
  emitImplementationEvent(job.organization_id, job.implementation_id, {
    type: "error",
    code,
  });
}

function schedulerFailure(error: unknown) {
  recordDiagnostic({
    source: "server",
    kind: "handled",
    event: "impl-scheduler-tick-failed",
    operation: { area: "ai", name: "implementation.scheduler" },
    error,
    organizationId: null,
  });
}

async function pumpScheduler(): Promise<void> {
  if (pumping) return;
  pumping = true;
  try {
    await recoverExpiredLeases().catch(schedulerFailure);
    await recoverStaleImplementations();
    while (activeJobs.size < getConfig().implementation.workers) {
      const job = await claimNextFairJob();
      if (!job) break;
      activeJobs.add(job.lease_token);
      void executeClaimedJob(job)
        .catch(schedulerFailure)
        .finally(() => {
          activeJobs.delete(job.lease_token);
          kickImplementationScheduler();
        });
    }
  } catch (error) {
    schedulerFailure(error);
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
