import type pg from "pg";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import {
  stepIntentSchema,
  stepReceiptSchema,
  type StepIntent,
} from "../../../shared/schemas/execution";
import { emitImplementationEvent } from "./events";
import {
  scopeOf,
  workspaceRef,
  type ImplementationExecutor,
  type WorkspaceExecutor,
} from "./execution";
import { LeaseInterrupted, withJobLease, type JobLease } from "./lease";
import { verifyReviewTrees } from "./review";
import {
  appendImplementationCheckpoint,
  type StoredImplementationRepoRow,
} from "./store";
import { ImplRuntimeError } from "./transport";

const active = new Map<string, AbortController>();
export function cancelActiveStep(token: string) {
  active.get(token)?.abort(new LeaseInterrupted("cancelled"));
}
export function acceptStepReceipt(intent: StepIntent, raw: unknown) {
  const result = stepReceiptSchema.safeParse(raw);
  if (
    !result.success ||
    !isDeepStrictEqual(result.data.assignment, intent.assignment) ||
    result.data.stepId !== intent.stepId ||
    result.data.output.role !== intent.role
  )
    throw new ImplRuntimeError("worker-failed");
  return result.data.output;
}

export async function retireVersions(
  job: JobLease,
  repos: StoredImplementationRepoRow[],
  workspace: WorkspaceExecutor,
) {
  for (const repo of repos) {
    if (repo.workspace_generation && repo.repository_id)
      await workspace.discardVersion(workspaceRef(scopeOf(job), repo));
  }
}

async function run(
  pool: pg.Pool,
  job: JobLease & { signal: AbortSignal },
  executor: ImplementationExecutor,
  intent: StepIntent,
) {
  await withJobLease(pool, job, async (db) => {
    await db.query(
      "UPDATE forgia_implementation SET current_phase = $2, updated_at = now() WHERE id = $1",
      [job.implementation_id, intent.role],
    );
    await appendImplementationCheckpoint(db, {
      id: randomUUID(),
      implementationId: job.implementation_id,
      jobId: job.id,
      cycle: intent.cycle,
      phase: intent.role,
      status: "started",
      summary: `Avvio agente ${intent.role} (ciclo ${intent.cycle})`,
    });
  });
  job.signal.throwIfAborted();
  const controller = new AbortController();
  active.set(job.lease_token, controller);
  const signal = AbortSignal.any([controller.signal, job.signal]);
  const timer = setTimeout(
    () => controller.abort(new ImplRuntimeError("runtime-timeout")),
    intent.timeoutMs,
  );
  try {
    emitImplementationEvent(job.organization_id, job.implementation_id, {
      type: "stage",
      stage: "starting",
      role: intent.role,
      cycle: intent.cycle,
    });
    const receipt = await executor.run(
      structuredClone(intent),
      signal,
      (event) => {
        if (!signal.aborted)
          emitImplementationEvent(
            job.organization_id,
            job.implementation_id,
            event,
          );
      },
    );
    signal.throwIfAborted();
    return acceptStepReceipt(intent, receipt);
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
    controller.abort();
    active.delete(job.lease_token);
  }
}

export async function dispatchStep(
  pool: pg.Pool,
  job: JobLease & { signal: AbortSignal },
  repos: StoredImplementationRepoRow[],
  request: StepIntent,
  executor: ImplementationExecutor,
  report: (error: unknown) => void,
) {
  const intent = stepIntentSchema.parse(request);
  const { workspace } = executor;
  if (intent.role === "reviewer")
    await verifyReviewTrees(job, repos, workspace);
  await executor.stage(structuredClone(intent), job.signal);
  try {
    const output = await run(pool, job, executor, intent);
    if (output.role !== "coder" && output.role !== "reviewer")
      return { output };
    // Recheck before importing bytes. The pointer change is fenced again
    // together with the checkpoint, against the original generation.
    await withJobLease(pool, job, async () => undefined);
    await executor.collect(structuredClone(intent), job.signal);
    const candidate = repos.map((repo) => ({
      ...repo,
      workspace_generation: intent.stepId,
    }));
    if (output.role === "coder") return { output, candidate };
    try {
      await verifyReviewTrees(job, candidate, workspace);
      await verifyReviewTrees(job, repos, workspace);
    } finally {
      await retireVersions(job, candidate, workspace).catch(report);
    }
    return { output };
  } finally {
    await executor.discard(intent).catch(report);
  }
}
