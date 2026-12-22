import { z } from "zod";
import {
  gitObjectId,
  implementationDiffStatsSchema,
  implStepInputSchema,
  implStepOutputSchema,
} from "./implementations.ts";

// Internal application messages. Lease tokens stay with the control plane.
const executionScopeSchema = z.strictObject({
  organizationId: z.uuid(),
  projectId: z.uuid(),
  implementationId: z.uuid(),
});
export type ExecutionScope = z.infer<typeof executionScopeSchema>;
export const workspaceRefSchema = executionScopeSchema.extend({
  repositoryId: z.uuid(),
  resourceId: z.uuid().nullable(),
  generation: z.uuid().nullable(),
});
export type WorkspaceRef = z.infer<typeof workspaceRefSchema>;

const assignmentSchema = executionScopeSchema.extend({
  version: z.literal(1),
  runnerId: z.uuid(),
  jobId: z.uuid(),
  attempt: z.int().positive(),
  deadlineAt: z.iso.datetime(),
});

const target = implStepInputSchema.shape.repositories.element
  .pick({
    id: true,
    name: true,
    baseBranch: true,
    baseCommit: true,
    rules: true,
  })
  .extend({
    resourceId: z.uuid().nullable(),
    generation: z.uuid().nullable(),
  });
export const stepIntentSchema = implStepInputSchema
  .pick({
    stepId: true,
    sessionEpoch: true,
    role: true,
    cycle: true,
    maxReviewCycles: true,
    branchName: true,
    provider: true,
    model: true,
    ticket: true,
    task: true,
    context: true,
    projectKnowledge: true,
    organizationKnowledge: true,
  })
  .extend({
    assignment: assignmentSchema,
    timeoutMs: implStepInputSchema.shape.timeoutMs.unwrap(),
    repositories: z
      .array(target)
      .min(1)
      .max(20)
      .refine((rows) => new Set(rows.map((r) => r.id)).size === rows.length),
  });
export type StepIntent = z.infer<typeof stepIntentSchema>;
export const stepReceiptSchema = z.strictObject({
  assignment: assignmentSchema,
  stepId: z.uuid(),
  output: implStepOutputSchema,
});
export type StepReceipt = z.infer<typeof stepReceiptSchema>;

export const snapshotSchema = z.strictObject({
  stats: implementationDiffStatsSchema.omit({
    patchCheck: true,
    artifactExpired: true,
  }),
  headCommit: gitObjectId,
  diffText: z.string().max(2 * 1024 * 1024),
});
export type Snapshot = z.infer<typeof snapshotSchema>;

export const patchResultSchema = implementationDiffStatsSchema.shape.patchCheck
  .unwrap()
  .pick({ status: true, exitCode: true })
  .refine(
    (result) =>
      result.status !== "skipped" &&
      (result.status !== "passed" || result.exitCode === 0),
  );

export const capacitySchema = z.strictObject({
  id: z.uuid(),
  organizationId: z.uuid(),
  available: z.boolean(),
  draining: z.boolean(),
  interview: z.int().min(0).max(2147483647),
  implementation: z.int().min(0).max(2147483647),
});
export type RunnerCapacity = z.infer<typeof capacitySchema>;
