import type {
  ImplementationDiffStats,
  ImplementationPatchCheck,
} from "../../../shared/schemas/implementations";
import {
  workspaceRefSchema,
  type ExecutionScope,
  type Snapshot,
  type StepIntent,
  type StepReceipt,
  type WorkspaceRef,
} from "../../../shared/schemas/execution";
import type { PreparationExecutor } from "./preparation-executor";

type Source = {
  repository_id: string | null;
  workspace_resource?: string | null;
  workspace_generation: string | null;
};
export function workspaceRef(
  scope: ExecutionScope,
  repo: Source,
): WorkspaceRef {
  return workspaceRefSchema.parse({
    ...scope,
    repositoryId: repo.repository_id,
    resourceId: repo.workspace_resource ?? null,
    generation: repo.workspace_generation,
  });
}
export function scopeOf(job: {
  organization_id: string;
  project_id: string;
  implementation_id: string;
}): ExecutionScope {
  return {
    organizationId: job.organization_id,
    projectId: job.project_id,
    implementationId: job.implementation_id,
  };
}

type Review = {
  baseCommit: string;
  stats: ImplementationDiffStats;
  diffText: string;
};
type PatchResult = Pick<ImplementationPatchCheck, "exitCode" | "status">;

// A single execution assignment owns these operations. The receipt may
// identify a step but never gets to choose the next generation or a path.
export interface WorkspaceExecutor {
  exists(ref: WorkspaceRef): Promise<boolean>;
  snapshot(
    ref: WorkspaceRef,
    baseCommit: string,
    rules: string[],
  ): Promise<Snapshot>;
  verify(ref: WorkspaceRef, review: Review): Promise<void>;
  check(
    ref: WorkspaceRef,
    baseCommit: string,
    tree: string,
    signal?: AbortSignal,
  ): Promise<PatchResult>;
  discardVersion(ref: WorkspaceRef): Promise<void>;
}
export type Progress = {
  type: "stage" | "text" | "thinking" | "tool";
  stage?: string;
  role?: string;
  delta?: string;
  tool?: string;
};
export interface ImplementationExecutor {
  readonly runnerId: string;
  // A projection already available to the policy check. No network I/O under lease locks.
  rules(ref: WorkspaceRef): Promise<string[]>;
  preparation: PreparationExecutor;
  workspace: WorkspaceExecutor;
  stage(intent: StepIntent, signal: AbortSignal): Promise<void>;
  run(
    intent: StepIntent,
    signal: AbortSignal,
    onEvent: (event: Progress) => void,
  ): Promise<StepReceipt>;
  collect(intent: StepIntent, signal: AbortSignal): Promise<void>;
  discard(intent: StepIntent): Promise<void>;
}

export interface CommitExecutor {
  exists(ref: WorkspaceRef): Promise<boolean>;
  commit(
    ref: WorkspaceRef,
    branch: string,
    message: string,
    review: Review,
  ): Promise<{ commitSha: string }>;
}
type PublicationOutcome =
  | { outcome: "pushed" }
  | { outcome: "refused"; errorCode: "git-branch-exists" | "git-push-failed" }
  | { outcome: "uncertain"; errorCode: "git-push-uncertain" };

// The publication capability is issued separately, after human approval.
// No AI step receives a publishing handle or a remote credential.
export interface PublicationExecutor {
  publish(
    request: { workspace: WorkspaceRef; branchName: string; commitSha: string },
    authorize: () => Promise<boolean>,
  ): Promise<PublicationOutcome>;
  resolve(branchName: string): Promise<string | null>;
}
