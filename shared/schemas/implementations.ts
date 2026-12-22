import { z } from "zod";
import { interviewErrorMessages } from "./ai-errors.ts";
import {
  aiProviderSchema,
  aiSelectionSchema,
  oauthCredentialSchema,
} from "./ai.ts";
import { DEFAULT_AI_EXCLUSIONS } from "./ai-exclusions.ts";
import { interviewUsageSchema } from "./interviews.ts";

export const implementationRoleSchema = z.enum([
  "supervisor",
  "planner",
  "coder",
  "reviewer",
]);
export type ImplementationRole = z.infer<typeof implementationRoleSchema>;

export const implementationStateSchema = z.enum([
  "queued",
  "running",
  "paused",
  "ready_for_review",
  "pushing",
  "pushed",
  "uncertain",
  "failed",
  "cancelled",
]);
type ImplementationState = z.infer<typeof implementationStateSchema>;

const implementationPhaseSchema = z.enum([
  "prepare",
  "supervisor",
  "planner",
  "coder",
  "reviewer",
  "awaiting_user",
  "push",
  "done",
]);
type ImplementationPhase = z.infer<typeof implementationPhaseSchema>;

const implementationRepoPushStateSchema = z.enum([
  "pending",
  "pushing",
  "pushed",
  "uncertain",
  "failed",
  "skipped",
]);
type ImplementationRepoPushState = z.infer<
  typeof implementationRepoPushStateSchema
>;

const implementationJobStateSchema = z.enum([
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
]);
type ImplementationJobState = z.infer<typeof implementationJobStateSchema>;

const implementationJobKindSchema = z.enum(["initial", "followup", "resume"]);
type ImplementationJobKind = z.infer<typeof implementationJobKindSchema>;

const implementationWorkspaceStatusSchema = z.enum([
  "active",
  "pending_cleanup",
  "cleaned",
]);
type ImplementationWorkspaceStatus = z.infer<
  typeof implementationWorkspaceStatusSchema
>;

const implementationMessageKindSchema = z.enum([
  "brief",
  "followup",
  "plan",
  "task",
  "implementation",
  "review",
  "correction_request",
  "summary",
  "error",
  "status",
]);
type ImplementationMessageKind = z.infer<
  typeof implementationMessageKindSchema
>;

// Every persisted message must be valid in the next agent's history.
const maxMessageLength = 32_000;
export const implementationLimits = {
  maxMessageLength,
  maxRepositories: 20,
  maxBranchLength: 120,
  minTimeoutMs: 60_000,
  maxTimeoutMs: 28_800_000, // 8 hours
  defaultTimeoutMs: 3_600_000, // 60 minutes
  minReviewCycles: 1,
  maxReviewCycles: 20,
  defaultReviewCycles: 3,
  minWorkspaceRetentionDays: 0,
  maxWorkspaceRetentionDays: 3650,
  defaultWorkspaceRetentionDays: 0,
  minArtifactRetentionDays: 0,
  maxArtifactRetentionDays: 3650,
  defaultArtifactPushedDays: 0,
  defaultArtifactUnpushedDays: 0,
  maxFollowupLength: 12_000,
  maxPlanLength: maxMessageLength,
  maxSummaryLength: 16_000,
  maxFindings: 40,
  maxDiffBytesPerRepo: 2 * 1024 * 1024,
  maxLogBytes: 512 * 1024,
  maxTicketIdLength: 120,
} as const;

const GIT_BRANCH_ALLOWED_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,119}$/;

export function isValidGitBranchName(value: string): boolean {
  if (
    !value ||
    value.length > implementationLimits.maxBranchLength ||
    !GIT_BRANCH_ALLOWED_RE.test(value)
  )
    return false;
  if (
    value.includes("..") ||
    value.includes("//") ||
    value.includes("/.") ||
    value.includes("./") ||
    value.endsWith("/") ||
    value.endsWith(".") ||
    value.endsWith("-") ||
    value.endsWith(".lock") ||
    value.includes(".lock/")
  )
    return false;
  return true;
}

export function defaultImplementationBranchName(
  ticketId: string,
  implementationId: string,
): string {
  const safeTicket = ticketId
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const shortId = implementationId.replace(/-/g, "").slice(0, 8).toLowerCase();
  const base = safeTicket
    ? `forgia/${safeTicket}-${shortId}`
    : `forgia/impl-${shortId}`;
  return isValidGitBranchName(base) ? base : `forgia/impl-${shortId}`;
}

const implementationBranchNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(implementationLimits.maxBranchLength)
  .refine(isValidGitBranchName, "Nome branch Git non valido.");

const versionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

const implementationAiSelectionSchema = aiSelectionSchema.extend({
  model: z.string().trim().min(1).max(200),
});

const implementationRoleModelsSchema = z.strictObject({
  supervisor: implementationAiSelectionSchema.optional(),
  planner: implementationAiSelectionSchema.optional(),
  coder: implementationAiSelectionSchema.optional(),
  reviewer: implementationAiSelectionSchema.optional(),
});

const implementationTicketIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(implementationLimits.maxTicketIdLength)
  .regex(/^[a-zA-Z0-9._-]+$/);

const implementationTransientGitTokenSchema = z.strictObject({
  repositoryId: z.uuid(),
  username: z.string().trim().min(1).max(200),
  token: z.string().min(1).max(4096),
});

export const implementationCreateSchema = z.strictObject({
  requestId: z.uuid().optional(),
  connectionId: z.uuid(),
  ticketId: implementationTicketIdSchema,
  repositoryIds: z
    .array(z.uuid())
    .min(1)
    .max(implementationLimits.maxRepositories)
    .refine((ids) => new Set(ids).size === ids.length, "Repository duplicati."),
  branchName: implementationBranchNameSchema.optional(),
  instructions: z
    .string()
    .trim()
    .max(implementationLimits.maxFollowupLength)
    .default(""),
  useProjectKnowledge: z.boolean().default(true),
  useOrganizationKnowledge: z.boolean().default(true),
  ai: implementationAiSelectionSchema.optional(),
  roleModels: implementationRoleModelsSchema.optional(),
  timeoutMs: z
    .number()
    .int()
    .min(implementationLimits.minTimeoutMs)
    .max(implementationLimits.maxTimeoutMs)
    .optional(),
  maxReviewCycles: z
    .number()
    .int()
    .min(implementationLimits.minReviewCycles)
    .max(implementationLimits.maxReviewCycles)
    .optional(),
  workspaceRetentionDays: z
    .number()
    .int()
    .min(implementationLimits.minWorkspaceRetentionDays)
    .max(implementationLimits.maxWorkspaceRetentionDays)
    .optional(),
  artifactRetentionPushedDays: z
    .number()
    .int()
    .min(implementationLimits.minArtifactRetentionDays)
    .max(implementationLimits.maxArtifactRetentionDays)
    .optional(),
  artifactRetentionUnpushedDays: z
    .number()
    .int()
    .min(implementationLimits.minArtifactRetentionDays)
    .max(implementationLimits.maxArtifactRetentionDays)
    .optional(),
  // Scoped to the queued job, only in local memory.
  gitTokens: z
    .array(implementationTransientGitTokenSchema)
    .max(implementationLimits.maxRepositories)
    .optional(),
});
export type ImplementationCreate = z.infer<typeof implementationCreateSchema>;

export const implementationProjectSettingsSchema = z.strictObject({
  revision: versionSchema.optional(),
  timeoutMs: z
    .number()
    .int()
    .min(implementationLimits.minTimeoutMs)
    .max(implementationLimits.maxTimeoutMs)
    .nullable(),
  maxReviewCycles: z
    .number()
    .int()
    .min(implementationLimits.minReviewCycles)
    .max(implementationLimits.maxReviewCycles)
    .nullable(),
  workspaceRetentionDays: z
    .number()
    .int()
    .min(implementationLimits.minWorkspaceRetentionDays)
    .max(implementationLimits.maxWorkspaceRetentionDays)
    .nullable(),
  artifactRetentionPushedDays: z
    .number()
    .int()
    .min(implementationLimits.minArtifactRetentionDays)
    .max(implementationLimits.maxArtifactRetentionDays)
    .nullable(),
  artifactRetentionUnpushedDays: z
    .number()
    .int()
    .min(implementationLimits.minArtifactRetentionDays)
    .max(implementationLimits.maxArtifactRetentionDays)
    .nullable(),
});
export type ImplementationProjectSettingsInput = z.infer<
  typeof implementationProjectSettingsSchema
>;

export const implementationCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("followup"),
    revision: versionSchema,
    message: z
      .string()
      .trim()
      .min(1)
      .max(implementationLimits.maxFollowupLength),
    ai: implementationAiSelectionSchema.optional(),
    roleModels: implementationRoleModelsSchema.optional(),
  }),
  z.strictObject({
    action: z.literal("resume"),
    gitTokens: z
      .array(implementationTransientGitTokenSchema)
      .max(implementationLimits.maxRepositories)
      .optional(),
    revision: versionSchema,
    ai: implementationAiSelectionSchema.optional(),
    roleModels: implementationRoleModelsSchema.optional(),
  }),
  z.strictObject({
    action: z.literal("cancel"),
    revision: versionSchema,
  }),
  z.strictObject({
    action: z.literal("updateBranch"),
    revision: versionSchema,
    branchName: implementationBranchNameSchema,
  }),
  z.strictObject({
    action: z.literal("push"),
    revision: versionSchema,
    confirmed: z.literal(true),
    branchName: implementationBranchNameSchema.optional(),
    commitMessage: z.string().trim().min(1).max(240).optional(),
    gitTokens: z
      .array(implementationTransientGitTokenSchema)
      .max(implementationLimits.maxRepositories)
      .optional(),
  }),
  z.strictObject({
    action: z.literal("reconcile"),
    revision: versionSchema,
    repositoryId: z.uuid(),
    outcome: z.enum(["pushed", "notPushed"]),
    gitToken: implementationTransientGitTokenSchema.optional(),
  }),
  z.strictObject({
    action: z.literal("delete"),
    revision: versionSchema,
  }),
]);
export type ImplementationCommand = z.infer<typeof implementationCommandSchema>;

const implementationDiffFileStatSchema = z.strictObject({
  path: z.string().min(1).max(1024),
  insertions: z.number().int().min(0),
  deletions: z.number().int().min(0),
  status: z.enum(["added", "modified", "deleted", "renamed", "other"]),
});

export const gitObjectId = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const patchCheckSchema = z.strictObject({
  kind: z.literal("git-diff-check"),
  mode: z.enum(["off", "report", "required"]),
  status: z.enum([
    "passed",
    "failed",
    "skipped",
    "unavailable",
    "timeout",
    "cancelled",
  ]),
  jobId: z.uuid(),
  repositoryId: z.uuid(),
  baseCommit: gitObjectId,
  tree: gitObjectId,
  diffDigest: z.string().regex(/^[a-f0-9]{64}$/),
  startedAt: z.iso.datetime(),
  durationMs: z.number().int().nonnegative(),
  exitCode: z.number().int().nullable(),
});
export type ImplementationPatchCheck = z.infer<typeof patchCheckSchema>;

export const implementationDiffStatsSchema = z.strictObject({
  artifactExpired: z.boolean().optional(),
  reviewTree: gitObjectId.optional(),
  patchCheck: patchCheckSchema.optional(),
  diffDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  filesChanged: z.number().int().min(0),
  insertions: z.number().int().min(0),
  deletions: z.number().int().min(0),
  truncated: z.boolean().default(false),
  files: z.array(implementationDiffFileStatSchema).max(500),
});
export type ImplementationDiffStats = z.infer<
  typeof implementationDiffStatsSchema
>;

const implementationReviewFindingSchema = z.strictObject({
  severity: z.enum(["critical", "major", "minor", "suggestion"]),
  repository: z.string().max(160).optional(),
  path: z.string().max(512).optional(),
  line: z.number().int().min(1).max(1_000_000).optional(),
  message: z.string().trim().min(1).max(2000),
});

export const implementationReviewSchema = z.strictObject({
  verdict: z.enum(["approved", "changes_requested"]),
  summary: z.string().trim().min(1).max(8000),
  criteriaMet: z.boolean(),
  testsSummary: z.string().max(4000).optional(),
  findings: z.array(implementationReviewFindingSchema).max(40),
});
type ImplementationReview = z.infer<typeof implementationReviewSchema>;

export const implementationSupervisorDecisionSchema = z.discriminatedUnion(
  "action",
  [
    z.strictObject({
      action: z.literal("delegate"),
      targetRole: z.enum(["planner", "coder", "reviewer"]),
      task: z.string().trim().min(1).max(8000),
      rationale: z.string().trim().min(1).max(4000),
    }),
    z.strictObject({
      action: z.literal("complete"),
      summary: z.string().trim().min(1).max(16_000),
    }),
    z.strictObject({
      action: z.literal("fail"),
      summary: z.string().trim().min(1).max(8000),
    }),
  ],
);

const implementationErrorMessages = {
  generic:
    "L’implementazione non è riuscita. Verifica i checkpoint, la connessione e i limiti dei provider AI, quindi riprendi o riavvia il passo.",
  authentication:
    "Il provider AI ha rifiutato la credenziale. Verifica o ricollega l’account in Integrazioni, poi riprendi l’implementazione.",
  limit:
    "Il provider AI ha raggiunto un limite d’uso o di credito. Verifica il piano in Integrazioni, poi riprendi l’implementazione.",
  model:
    "Il modello AI selezionato non è disponibile con questo account. Seleziona un altro modello e riprendi l’implementazione.",
  unavailable:
    "Il provider AI o il pool worker non è raggiungibile. Il checkpoint è stato salvato: riprendi l’implementazione tra poco.",
  timeout:
    "L’implementazione ha superato il timeout configurato. I risultati prodotti restano salvati nel workspace e nei checkpoint.",
  cancelled:
    "Implementazione annullata. Workspace e checkpoint sono conservati.",
  workspaceMissing:
    "Il workspace locale non è disponibile sul server. Avvia una nuova implementazione oppure verifica lo storage.",
  gitCloneFailed:
    "Impossibile clonare il repository per l’implementazione. Verifica credenziali, branch e connettività Git.",
  gitPushFailed:
    "Push rifiutato dal repository remoto. Verifica permessi di scrittura, protezioni branch e assenza di conflitti.",
  gitBranchExists:
    "Il branch esiste già sul repository remoto. Rinomina il branch prima di approvare il push.",
  gitPushUncertain:
    "Esito del push incerto. Verifica sul repository remoto se il branch è stato creato e riconcilia manualmente prima di riprovare.",
  maxCyclesReached:
    "Raggiunto il numero massimo di cicli di revisione. Controlla il diff e i rilievi dell’ultimo reviewer prima di procedere o inviare un follow-up.",
  busy: "Il pool di implementazione è temporaneamente saturo. La richiesta resta in coda.",
} as const;

export function implementationErrorMessage(code: unknown): string {
  switch (code) {
    case "access-revoked":
      return "Accesso o configurazione cambiati. Verifica progetto, repository e provider prima di riprendere.";
    case "provider-auth":
    case "credential-required":
      return implementationErrorMessages.authentication;
    case "tool-limit":
      return interviewErrorMessages.toolLimit;
    case "provider-limit":
      return implementationErrorMessages.limit;
    case "provider-model":
    case "model-not-supported":
      return implementationErrorMessages.model;
    case "provider-unavailable":
      return implementationErrorMessages.unavailable;
    case "runtime-timeout":
      return implementationErrorMessages.timeout;
    case "cancelled":
      return implementationErrorMessages.cancelled;
    case "workspace-missing":
      return implementationErrorMessages.workspaceMissing;
    case "workspace-full":
      return "Spazio o quota esauriti durante la copia del workspace. Chiedi all’amministratore di verificare i volumi prima di riprendere.";
    case "workspace-bytes":
      return "Il workspace supera il limite di spazio per la copia. Verifica la dimensione dei repository e dei file generati prima di riprendere.";
    case "workspace-entries":
      return "Il workspace contiene troppi file o cartelle. Verifica i repository e i file generati prima di riprendere.";
    case "workspace-depth":
      return "Il workspace supera la profondità massima delle cartelle. Verifica i percorsi prima di riprendere.";
    case "git-token-required":
      return "Il token Git temporaneo non è più disponibile. Inseriscilo di nuovo per riprendere la preparazione.";
    case "git-auth":
      return "Git ha rifiutato l’accesso. Verifica le credenziali e i permessi prima di riprendere.";
    case "git-clone-timeout":
      return "Tempo di clonazione esaurito. Verifica la connessione Git e riprendi la preparazione.";
    case "git-clone-failed":
      return implementationErrorMessages.gitCloneFailed;
    case "git-push-failed":
      return implementationErrorMessages.gitPushFailed;
    case "review-invalid":
      return "Il diff è incompleto o il workspace è cambiato. Invia un follow-up per generare una nuova revisione.";
    case "patch-check-failed":
      return "Controllo Git obbligatorio non superato. Verifica gli spazi e i marcatori di conflitto nel diff. Invia un follow-up per ripetere il controllo.";
    case "git-branch-exists":
      return implementationErrorMessages.gitBranchExists;
    case "git-push-uncertain":
      return implementationErrorMessages.gitPushUncertain;
    case "max-cycles-reached":
      return implementationErrorMessages.maxCyclesReached;
    case "runtime-busy":
      return implementationErrorMessages.busy;
    default:
      return implementationErrorMessages.generic;
  }
}

export interface ImplementationRepoRecord {
  id: string;
  repositoryId: string | null;
  repositoryName: string;
  baseBranch: string;
  baseCommit: string | null;
  headCommit: string | null;
  pushState: ImplementationRepoPushState;
  pushedBranch: string | null;
  pushedCommit: string | null;
  pushedAt: string | null;
  diffStats: ImplementationDiffStats | null;
  hasDiffArtifact: boolean;
  lastErrorCode: string | null;
  hasSavedCredential: boolean;
  visibility: "public" | "private" | null;
}

export interface ImplementationMessageRecord {
  id: string;
  seq: number;
  role: "user" | ImplementationRole | "system";
  cycle: number;
  kind: ImplementationMessageKind;
  content: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface ImplementationCheckpointRecord {
  id: string;
  jobId: string;
  seq: number;
  cycle: number;
  phase:
    | "prepare"
    | "supervisor"
    | "planner"
    | "coder"
    | "reviewer"
    | "verify"
    | "snapshot";
  status: "started" | "completed" | "failed" | "aborted";
  summary: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface ImplementationActiveJob {
  id: string;
  kind: ImplementationJobKind;
  state: ImplementationJobState;
  queuePosition: number | null;
  queueLength: number | null;
  heartbeatAt: string | null;
  deadlineAt: string;
  attempts: number;
  maxAttempts: number;
  cancelRequested: boolean;
  errorCode: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface ImplementationSummary {
  id: string;
  ownerId: string;
  ownerName: string;
  isOwner: boolean;
  connectionId: string | null;
  externalTicketId: string;
  ticketTitle: string;
  branchName: string;
  state: ImplementationState;
  currentPhase: ImplementationPhase;
  preparedRepositories: number;
  cycleCount: number;
  maxReviewCycles: number;
  repositoryCount: number;
  pushedRepoCount: number;
  workspaceStatus: ImplementationWorkspaceStatus;
  activeJob: Pick<
    ImplementationActiveJob,
    | "id"
    | "state"
    | "kind"
    | "queuePosition"
    | "heartbeatAt"
    | "cancelRequested"
  > | null;
  updatedAt: string;
  createdAt: string;
}

export interface ImplementationDetail {
  id: string;
  projectId: string;
  ownerId: string;
  ownerName: string;
  isOwner: boolean;
  connectionId: string | null;
  externalTicketId: string;
  ticketSnapshot: {
    id: string;
    title: string;
    description: string;
    status: string;
    url: string | null;
    key?: string;
  };
  branchName: string;
  state: ImplementationState;
  revision: number;
  currentPhase: ImplementationPhase;
  preparedRepositories: number;
  cycleCount: number;
  maxReviewCycles: number;
  timeoutMs: number;
  workspaceRetentionDays: number;
  artifactRetentionPushedDays: number;
  artifactRetentionUnpushedDays: number;
  defaultProvider: z.infer<typeof aiProviderSchema>;
  defaultModel: string;
  roleModels: Partial<
    Record<
      ImplementationRole,
      {
        provider: z.infer<typeof aiProviderSchema>;
        model: string;
        revision: number;
      }
    >
  >;
  exclusions: { capturedAt: string | null; ruleCount: number };
  useProjectKnowledge: boolean;
  useOrganizationKnowledge: boolean;
  latestPlan: string | null;
  latestReview: ImplementationReview | null;
  latestSummary: string | null;
  usage: z.infer<typeof interviewUsageSchema> | null;
  pendingPush: {
    repositoryId: string;
    branchName: string;
    commitSha: string;
    startedAt: string;
  } | null;
  workspaceStatus: ImplementationWorkspaceStatus;
  artifactsExpireAt: string | null;
  workspaceExpireAt: string | null;
  lastErrorCode: string | null;
  repositories: ImplementationRepoRecord[];
  messages: ImplementationMessageRecord[];
  messagesTotal: number;
  messagesHasMore: boolean;
  checkpoints: ImplementationCheckpointRecord[];
  checkpointsTotal: number;
  checkpointsHasMore: boolean;
  activeJob: ImplementationActiveJob | null;
  createdAt: string;
  updatedAt: string;
}

function parseSseDataBlock(block: string): unknown {
  const line = block.split("\n").find((entry) => entry.startsWith("data:"));
  if (!line) return null;
  try {
    return JSON.parse(line.slice(5).trim());
  } catch {
    return null;
  }
}

export async function consumeSseStream(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onEvent: (event: unknown) => boolean | void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (!signal.aborted) {
      const part = await reader.read();
      if (part.done) break;
      buffer += decoder.decode(part.value, { stream: true });
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() || "";
      for (const block of blocks) {
        const parsed = parseSseDataBlock(block);
        if (parsed !== null && onEvent(parsed) === true) return;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export interface ImplementationEffectiveSettings {
  revision: number;
  defaults: {
    timeoutMs: number;
    maxReviewCycles: number;
    workspaceRetentionDays: number;
    artifactRetentionPushedDays: number;
    artifactRetentionUnpushedDays: number;
  };
  overrides: {
    timeoutMs: number | null;
    maxReviewCycles: number | null;
    workspaceRetentionDays: number | null;
    artifactRetentionPushedDays: number | null;
    artifactRetentionUnpushedDays: number | null;
  };
  effective: {
    timeoutMs: number;
    maxReviewCycles: number;
    workspaceRetentionDays: number;
    artifactRetentionPushedDays: number;
    artifactRetentionUnpushedDays: number;
  };
}

const knowledgeEntries = z
  .array(
    z.strictObject({
      title: z.string().min(1).max(160),
      category: z.enum([
        "architecture",
        "domain",
        "decisions",
        "conventions",
        "other",
      ]),
      content: z.string().min(1).max(65536),
    }),
  )
  .max(20)
  .optional();

const runtimeProviderSchema = z.enum([
  "openai",
  "anthropic",
  "google",
  "openai-codex",
  "github-copilot",
  "opencode",
  "openai-compatible",
  "fixture",
]);

const runtimeModelFields = {
  provider: runtimeProviderSchema,
  model: z.string().min(1).max(200),
  baseUrl: z.string().max(512).optional(),
  apiKey: z.string().max(4096),
  credential: oauthCredentialSchema.optional(),
};

const implWorkspaceRepoSchema = z.strictObject({
  id: z.uuid(),
  name: z.string().min(1).max(160),
  baseBranch: z.string().min(1).max(255),
  baseCommit: z.string().regex(/^[a-f0-9]{40,64}$/),
  // Relative to FORGIA_IMPL_WORKSPACES_DIR: <orgId>/<projectId>/<stepId>/<repoId>
  path: z
    .string()
    .regex(/^[a-f0-9-]{36}\/[a-f0-9-]{36}\/[a-f0-9-]{36}\/[a-f0-9-]{36}$/),
  rules: z
    .array(z.string().max(256))
    .max(410)
    .default([...DEFAULT_AI_EXCLUSIONS]),
});

export const implStepInputSchema = z.strictObject({
  stepId: z.uuid(),
  sandboxId: z.number().int().min(2000).max(2147483647),
  implementationId: z.uuid(),
  sessionKey: z.uuid(),
  sessionEpoch: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
  role: implementationRoleSchema,
  cycle: z.number().int().min(0).max(100),
  maxReviewCycles: z.number().int().min(1).max(20),
  branchName: z.string().min(1).max(120),
  timeoutMs: z.number().int().min(5000).max(7_200_000).optional(),
  ...runtimeModelFields,
  ticket: z.strictObject({
    id: z.string().min(1).max(120),
    title: z.string().min(1).max(500),
    description: z.string().max(64_000),
    status: z.string().max(120),
    key: z.string().max(120).optional(),
    comments: z
      .array(
        z.strictObject({
          author: z.string().max(200),
          body: z.string().max(16_000),
          createdAt: z.string().max(80).optional(),
        }),
      )
      .max(20)
      .optional(),
  }),
  repositories: z.array(implWorkspaceRepoSchema).min(1).max(20),
  task: z.string().max(16_000),
  context: z.strictObject({
    latestPlan: z.string().max(implementationLimits.maxPlanLength).optional(),
    latestReview: implementationReviewSchema.optional(),
    diffSummary: z.string().max(64_000).optional(),
    userFollowups: z.array(z.string().max(12_000)).max(50),
    history: z
      .array(
        z.strictObject({
          role: z.enum([
            "user",
            "supervisor",
            "planner",
            "coder",
            "reviewer",
            "system",
          ]),
          cycle: z.number().int().min(0),
          kind: z.string().max(40),
          content: z.string().max(implementationLimits.maxMessageLength),
        }),
      )
      .max(80),
  }),
  projectKnowledge: knowledgeEntries,
  organizationKnowledge: knowledgeEntries,
});
export type ImplStepInput = z.infer<typeof implStepInputSchema>;

export const implStepOutputSchema = z.discriminatedUnion("role", [
  z.strictObject({
    role: z.literal("supervisor"),
    decision: implementationSupervisorDecisionSchema,
    skillVersion: z.string().regex(/^[a-f0-9]{64}$/),
    usage: interviewUsageSchema.optional(),
  }),
  z.strictObject({
    role: z.literal("planner"),
    plan: z.string().trim().min(1).max(implementationLimits.maxPlanLength),
    skillVersion: z.string().regex(/^[a-f0-9]{64}$/),
    usage: interviewUsageSchema.optional(),
  }),
  z.strictObject({
    role: z.literal("coder"),
    summary: z.string().trim().min(1).max(16_000),
    testsRun: z.string().max(4000).optional(),
    skillVersion: z.string().regex(/^[a-f0-9]{64}$/),
    usage: interviewUsageSchema.optional(),
  }),
  z.strictObject({
    role: z.literal("reviewer"),
    review: implementationReviewSchema,
    skillVersion: z.string().regex(/^[a-f0-9]{64}$/),
    usage: interviewUsageSchema.optional(),
  }),
]);
export type ImplStepOutput = z.infer<typeof implStepOutputSchema>;
