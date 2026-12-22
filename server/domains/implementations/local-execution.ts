import type pg from "pg";
import type { StepIntent } from "../../../shared/schemas/execution";
import {
  consumeSseStream,
  type ImplStepInput,
} from "../../../shared/schemas/implementations";
import { acquireAi } from "../ai/service";
import { withJobLease, type JobLease } from "./lease";
import { stageStep, copyStepResult, discardStep } from "./step-workspace";
import { localWorkspace, localMaintenance } from "./local-workspace";
import { localPreparation } from "./local-preparation";
import { composeRunnerId } from "./placement";
import {
  abortImplStep,
  executeImplStep,
  openImplStepStream,
} from "./transport";
import type { ImplementationExecutor, Progress } from "./execution";

function repositories(intent: StepIntent): ImplStepInput["repositories"] {
  const { organizationId, projectId } = intent.assignment;
  return intent.repositories.map(
    ({ id, name, baseBranch, baseCommit, rules }) => ({
      id,
      name,
      baseBranch,
      baseCommit,
      rules,
      path: [organizationId, projectId, intent.stepId, id].join("/"),
    }),
  );
}
function sources(intent: StepIntent) {
  return intent.repositories.map((r) => ({
    repository_id: r.id,
    workspace_resource: r.resourceId,
    workspace_generation: r.generation,
  }));
}

async function relay(
  stepId: string,
  signal: AbortSignal,
  onEvent: (event: Progress) => void,
) {
  const res = await openImplStepStream(stepId, signal);
  if (!res?.body) return;
  await consumeSseStream(res.body, signal, (raw) => {
    const { type, stage, role, delta, tool } = raw as Progress;
    if (
      !signal.aborted &&
      (type === "stage" ||
        type === "text" ||
        type === "thinking" ||
        type === "tool")
    )
      onEvent({ type, stage, role, delta, tool });
  });
}

// Transitional binding for the Compose pool. Only this adapter knows the
// runtime's relative layout, local credential broker and Unix identity.
export function localExecution(
  pool: pg.Pool,
  job: JobLease & { attempts: number },
): ImplementationExecutor {
  return {
    runnerId: composeRunnerId,
    rules: localMaintenance.rules,
    preparation: localPreparation(pool, job),
    workspace: localWorkspace,
    async stage(intent, signal) {
      await withJobLease(pool, job, (db) =>
        db.query(
          `INSERT INTO public.forgia_implementation_step_cleanup
     (step_id,organization_id,project_id,job_id,attempt,runner_id) VALUES ($1,$2,$3,$4,$5,$6)`,
          [
            intent.stepId,
            job.organization_id,
            job.project_id,
            job.id,
            job.attempts,
            composeRunnerId,
          ],
        ),
      );
      await stageStep(
        job,
        intent.stepId,
        sources(intent),
        repositories(intent),
        signal,
      );
    },
    async run(intent, signal, onEvent) {
      const { assignment, ...step } = intent;
      const ai = await acquireAi(job.owner_id, step.provider, pool);
      const sandboxId = await withJobLease(
        pool,
        job,
        async (db) =>
          (
            await db.query<{ id: number }>(
              "SELECT nextval('public.forgia_implementation_step_identity')::int AS id",
            )
          ).rows[0]!.id,
      );
      signal.throwIfAborted();
      const stream = new AbortController();
      const abort = () => {
        stream.abort();
        void abortImplStep(step.stepId);
      };
      signal.addEventListener("abort", abort, { once: true });
      const progress = relay(step.stepId, stream.signal, onEvent).catch(
        () => undefined,
      );
      try {
        const output = await executeImplStep(
          {
            ...step,
            implementationId: assignment.implementationId,
            sessionKey: assignment.implementationId,
            repositories: repositories(intent),
            sandboxId,
            apiKey: ai.apiKey,
            ...(ai.baseUrl ? { baseUrl: ai.baseUrl } : {}),
            ...(ai.credential ? { credential: ai.credential } : {}),
          },
          signal,
        );
        return { assignment, stepId: step.stepId, output };
      } finally {
        signal.removeEventListener("abort", abort);
        stream.abort();
        await progress;
      }
    },
    async collect(intent, signal) {
      await copyStepResult(
        job,
        intent.stepId,
        sources(intent),
        repositories(intent),
        signal,
      );
    },
    discard: (intent) => discardStep(job, intent.stepId),
  };
}
