import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import type pg from "pg";
import { getConfig } from "../../lib/config";
import { defaultOrganizationId } from "../organizations/schema";
import {
  getOrganizationDatabase,
  getRootDatabase,
  transaction,
} from "../../lib/database";
import { decryptValue } from "../../lib/encryption";
import { acquireAi } from "../ai/service";
import {
  implementationWorkspacePath,
  workspaceExists,
} from "../repositories/git-workspace";
import { recordDiagnostic } from "../audit/diagnostics";
import type { ImplStepInput } from "../../../shared/schemas/implementations";
import {
  consumeSseStream,
  type ImplementationRole,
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
  stageStep,
  discardStep,
  copyStepResult,
  discardVersions,
} from "./step-workspace";
import {
  captureDiffSnapshots,
  verifyReviewTrees,
  verifyCompletion,
  lockReviewEvidence,
} from "./review";
import { emitImplementationEvent } from "./events";
import {
  abortImplStep,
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
const POLL_INTERVAL_MS = 2_500;

const activeJobs = new Set<string>();
const activeStepsByLease = new Map<string, string>();
let schedulerTimer: ReturnType<typeof setInterval> | undefined;
let pumping = false;

export function activeStepIdForLease(token: string): string | undefined {
  return activeStepsByLease.get(token);
}

interface ClaimedJob extends JobLease {
  kind: "initial" | "followup" | "resume";
  deadline_at: Date;
  attempts: number;
  max_attempts: number;
  resume_from_seq: number;
  schema_name: string;
}

let lastStaleSweepAt = 0;

const recoveryBatchSize = 32;
const stalePushCondition =
  "i.state='pushing' AND i.updated_at < now() - interval '15 minutes'";
function orphanCondition(parameter: number) {
  return `i.state='queued' AND i.updated_at < now() - interval '2 minutes'
    AND NOT EXISTS (SELECT 1 FROM public.forgia_implementation_job j
      WHERE j.organization_id=$${parameter} AND j.implementation_id=i.id
        AND j.state IN ('queued','running'))`;
}

type SweepOrganization = { id: string; schema_name: string };

// Installation maintenance only. Probe for work without opening a connection
// in every tenant pool. Return only registry IDs, never implementation data.
async function recoveryCandidates(
  root: pg.Pool,
  batch: SweepOrganization[],
): Promise<SweepOrganization[]> {
  const valid = batch.filter(({ id, schema_name }) => {
    // Never let PostgreSQL truncate a long identifier to another schema.
    if (
      /^organization_[a-z0-9_]+$/.test(schema_name) &&
      schema_name.length <= 63 &&
      (schema_name === "organization_default") ===
        (id === defaultOrganizationId)
    )
      return true;
    schedulerFailure(new Error("invalid-organization-scope"));
    return false;
  });
  if (!valid.length) return [];
  const checks = valid.map(({ schema_name }, index) => {
    const schema =
      schema_name === "organization_default" ? "public" : schema_name;
    const id = "$" + (index + 1);
    return `SELECT ${id}::uuid AS id WHERE EXISTS (
      SELECT 1 FROM "${schema}".forgia_implementation i
      WHERE (${stalePushCondition}) OR (${orphanCondition(index + 1)})
    )`;
  });
  try {
    const { rows } = await root.query<{ id: string }>(
      checks.join(" UNION ALL "),
      valid.map(({ id }) => id),
    );
    const ids = new Set(rows.map(({ id }) => id));
    return valid.filter((org) => ids.has(org.id));
  } catch (error) {
    // One schema may still be migrating. Isolate that failure and keep
    // sweeping the others through the normal, scoped path.
    schedulerFailure(error);
    return valid;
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
    await root.query<SweepOrganization>(
      "SELECT id, schema_name FROM public.forgia_organization ORDER BY id",
    )
  ).rows;
  const candidates: SweepOrganization[] = [];
  for (let i = 0; i < orgs.length; i += recoveryBatchSize) {
    const batch = orgs.slice(i, i + recoveryBatchSize);
    candidates.push(...(await recoveryCandidates(root, batch)));
  }
  for (const org of candidates) {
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
            `UPDATE forgia_implementation i
             SET state = CASE WHEN pending_push IS NOT NULL THEN 'uncertain' ELSE 'ready_for_review' END,
                 current_phase = CASE WHEN pending_push IS NOT NULL THEN current_phase ELSE 'awaiting_user' END,
                 last_error_code = CASE WHEN pending_push IS NOT NULL THEN 'git-push-uncertain' ELSE 'git-push-failed' END,
                 revision = revision + 1,
                 updated_at = now()
             WHERE ${stalePushCondition}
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

export async function claimNextFairJob(): Promise<ClaimedJob | null> {
  const cfg = getConfig().implementation;
  if (activeJobs.size >= cfg.workers) return null;
  const root = getRootDatabase();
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
         ), candidate AS (
           SELECT j.id
           FROM public.forgia_implementation_job j
           LEFT JOIN org_load ol ON ol.organization_id = j.organization_id
           LEFT JOIN user_load ul ON ul.organization_id = j.organization_id AND ul.owner_id = j.owner_id
           LEFT JOIN project_load pl ON pl.organization_id = j.organization_id AND pl.project_id = j.project_id
           WHERE j.state = 'queued'
             AND j.cancel_requested = false
             AND (j.retry_after IS NULL OR j.retry_after <= now())
             AND (SELECT coalesce(sum(cnt), 0) FROM org_load) < $6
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
          leaseSeconds,
          cfg.workers,
          cfg.maxConcurrentPerProject,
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

async function relayStepStream(
  job: JobLease,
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
    if (signal.aborted) return;
    if (
      ev.type === "stage" ||
      ev.type === "text" ||
      ev.type === "thinking" ||
      ev.type === "tool"
    ) {
      emitImplementationEvent(job.organization_id, job.implementation_id, {
        ...ev,
        type: ev.type,
      });
    }
  });
}

async function applyStepOutcome(params: {
  orgDb: ReturnType<typeof getOrganizationDatabase>;
  job: ClaimedJob;
  repos: StoredImplementationRepoRow[];
  currentRow: StoredImplementationRow;
  diffSummary: string;
  output: Awaited<ReturnType<typeof executeImplStep>>;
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
    );
    const previous = repos.splice(0, repos.length, ...candidate);
    await discardVersions(job, previous).catch(schedulerFailure);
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
  if (finish?.state === "completed") await verifyCompletion(orgDb, job, repos);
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
}): Promise<Omit<ImplStepInput, "sandboxId">> {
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
          path: `${job.organization_id}/${job.project_id}/${params.stepId}/${repo.repository_id}`,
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

async function dispatchStep(
  orgDb: pg.Pool,
  job: ClaimedJob & { signal: AbortSignal },
  repos: StoredImplementationRepoRow[],
  stepInput: Omit<ImplStepInput, "sandboxId">,
) {
  const stepId = stepInput.stepId;
  if (stepInput.role === "reviewer") await verifyReviewTrees(job, repos);
  await withJobLease(orgDb, job, (db) =>
    db.query(
      `INSERT INTO public.forgia_implementation_step_cleanup
     (step_id,organization_id,project_id,job_id,attempt) VALUES ($1,$2,$3,$4,$5)`,
      [stepId, job.organization_id, job.project_id, job.id, job.attempts],
    ),
  );
  await stageStep(job, stepId, repos, stepInput.repositories, job.signal);
  try {
    const sandboxId = await withJobLease(orgDb, job, async (db) => {
      await db.query(
        "UPDATE forgia_implementation SET current_phase = $2, updated_at = now() WHERE id = $1",
        [job.implementation_id, stepInput.role],
      );
      await appendImplementationCheckpoint(db, {
        id: randomUUID(),
        implementationId: job.implementation_id,
        jobId: job.id,
        cycle: stepInput.cycle,
        phase: stepInput.role,
        status: "started",
        summary: `Avvio agente ${stepInput.role} (ciclo ${stepInput.cycle})`,
      });
      return (
        await db.query<{ id: number }>(
          "SELECT nextval('public.forgia_implementation_step_identity')::int AS id",
        )
      ).rows[0]!.id;
    });
    job.signal.throwIfAborted();
    activeStepsByLease.set(job.lease_token, stepId);
    emitImplementationEvent(job.organization_id, job.implementation_id, {
      type: "stage",
      stage: "starting",
      role: stepInput.role,
      cycle: stepInput.cycle,
    });

    const controller = new AbortController();
    const abort = () => {
      controller.abort();
      void abortImplStep(stepId);
    };
    job.signal.addEventListener("abort", abort, { once: true });
    const abortTimer = setTimeout(abort, stepInput.timeoutMs!);
    const streamRelay = relayStepStream(job, stepId, controller.signal).catch(
      () => undefined,
    );
    let output;
    try {
      output = await executeImplStep(
        { ...stepInput, sandboxId },
        controller.signal,
      );
    } finally {
      job.signal.removeEventListener("abort", abort);
      controller.abort();
      clearTimeout(abortTimer);
      await streamRelay;
      activeStepsByLease.delete(job.lease_token);
    }

    job.signal.throwIfAborted();
    if (output.role !== stepInput.role)
      throw new ImplRuntimeError("worker-failed");

    if (output.role !== "coder" && output.role !== "reviewer")
      return { output };
    // Discard a late result before importing any bytes. The pointer change
    // and the checkpoint are fenced again in one transaction after import.
    await withJobLease(orgDb, job, async () => undefined);
    const candidate = await copyStepResult(
      job,
      stepId,
      repos,
      stepInput.repositories,
      job.signal,
    );
    if (output.role === "reviewer") {
      try {
        await verifyReviewTrees(job, candidate);
        await verifyReviewTrees(job, repos);
      } finally {
        await discardVersions(job, candidate).catch(schedulerFailure);
      }
      return { output };
    }
    return { output, candidate };
  } finally {
    await discardStep(job, stepId).catch(schedulerFailure);
  }
}

export async function executeClaimedJob(claim: ClaimedJob): Promise<void> {
  const orgDb = getOrganizationDatabase(
    claim.organization_id,
    claim.schema_name,
  );
  const cfg = getConfig().implementation;
  const access: ExecutionAccess = { pool: orgDb };
  const watch = watchLease({ ...claim, access }, claim.deadline_at);
  const job = { ...claim, access, signal: watch.signal };
  let started = false;
  try {
    const initial = await withJobLease(
      orgDb,
      job,
      async (db, row) => {
        const repos = (
          await db.query<StoredImplementationRepoRow>(
            "SELECT * FROM forgia_implementation_repo WHERE implementation_id = $1 AND push_state <> 'pushed' ORDER BY lower(repository_name), id",
            [job.implementation_id],
          )
        ).rows;
        await db.query(
          "UPDATE forgia_implementation SET state = 'running', runtime_session_epoch=runtime_session_epoch+1, latest_review=NULL, last_error_code = NULL, revision = revision + 1, updated_at = now() WHERE id = $1",
          [job.implementation_id],
        );
        row.runtime_session_epoch += 1;
        row.latest_review = null;
        const knowledge = await loadKnowledgeEntries(
          db,
          job.organization_id,
          job.project_id,
          row.use_project_knowledge,
          row.use_organization_knowledge,
        );
        return { row, repos, knowledge };
      },
      { initial: true },
    );
    started = true;

    // Verify all workspaces exist before running agents.
    for (const repo of initial.repos) {
      if (!repo.repository_id) continue;
      const wsDir = implementationWorkspacePath(
        job.organization_id,
        job.project_id,
        job.implementation_id,
        repo.repository_id,
        repo.workspace_generation,
      );
      if (!(await workspaceExists(wsDir))) {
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
      );
      const applied = await applyStepOutcome({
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
    await verifyCompletion(orgDb, job, initial.repos);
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
    activeStepsByLease.delete(job.lease_token);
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
        phase: "supervisor",
        status: "failed",
        summary: `Interrotto (${code}). Riprendibile dal checkpoint precedente.`,
        payload: { errorCode: code },
      });
    },
    { initial: !started, finish: { state: "failed", code } },
  );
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
