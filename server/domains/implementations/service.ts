import { isDeepStrictEqual } from "node:util";
import { assertSystemCurrent } from "../ticketing/systems";
import { captureImplementationPolicy } from "./file-policy";
import { pinExecutionAccess, selectedConnections } from "./execution-access";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import {
  currentOrganizationId,
  getDatabase,
  transaction,
} from "../../lib/database";
import { decryptValue, repositoryIdentity } from "../../lib/encryption";
import { getConfig } from "../../lib/config";
import { fail } from "../../lib/security";
import { defaultAi, interviewAi } from "../ai/service";
import { captureExclusionPolicy } from "../repositories/exclusions";
import { diffDigest } from "../repositories/git-diff";
import { repositoryUrl } from "../repositories/url";
import {
  cloneImplementationWorkspace,
  implementationWorkspacePath,
  removeImplementationWorkspace,
  switchWorkspaceBranch,
  workspaceExists,
} from "../repositories/git-workspace";
import { ticketingProvider } from "../ticketing/registry";
import { ticketContext } from "../interviews/store";
import { lockProjects, projectAudit } from "../projects/policy";
import {
  defaultImplementationBranchName,
  implementationRoleSchema,
  type ImplementationCommand,
  type ImplementationCreate,
  type ImplementationProjectSettingsInput,
  type ImplementationDetail,
} from "../../../shared/schemas/implementations";
import { readEncryptedDiffArtifact } from "./artifact-storage";
import { abortImplStep } from "./transport";
import { emitImplementationEvent } from "./events";
import {
  appendImplementationCheckpoint,
  appendImplementationMessage,
  applyAiSelectionOverrides,
  authorizeProjectImplementationRead,
  authorizeProjectImplementationWrite,
  getImplementationDetail,
  assertBranchAvailable,
  lockOwnerImplementation,
  readImplementationRow,
  resolveEffectiveSettings,
  type StoredImplementationRow,
} from "./store";
import { activeStepIdForLease, kickImplementationScheduler } from "./scheduler";

// Count both states so a retry never has to compete for admission. A running
// cancellation owns its slot until the worker or lease recovery retires it.
async function assertQueueCapacity(
  db: PoolClient,
  orgId: string,
  projectId: string,
  ownerId: string,
) {
  const cfg = getConfig().implementation;
  const result = await db.query<{ full: boolean }>(
    `SELECT public.forgia_outstanding_count() >= $4
       OR count(*) FILTER (WHERE organization_id=$1) >= $5
       OR count(*) FILTER (WHERE organization_id=$1 AND project_id=$2) >= $6
       OR count(*) FILTER (WHERE organization_id=$1 AND owner_id=$3) >= $7 AS full
     FROM public.forgia_implementation_job WHERE state IN ('queued','running')`,
    [
      orgId,
      projectId,
      ownerId,
      cfg.maxOutstanding,
      cfg.maxOutstandingPerOrg,
      cfg.maxOutstandingPerProject,
      cfg.maxOutstandingPerUser,
    ],
  );
  if (result.rows[0]!.full)
    fail(
      429,
      "Limite di implementazioni in coda o in esecuzione raggiunto. Riprova più tardi.",
    );
}

async function enqueueJob(
  db: PoolClient,
  params: {
    jobId: string;
    orgId: string;
    projectId: string;
    implementationId: string;
    ownerId: string;
    kind: "initial" | "followup" | "resume";
    timeoutMs: number;
    resumeFromSeq?: number;
  },
) {
  // Both entry points hold the installation-wide lockProjects lock. READ
  // COMMITTED gives this statement a fresh snapshot after any lock wait.
  await assertQueueCapacity(db, params.orgId, params.projectId, params.ownerId);
  await pinExecutionAccess(db, params.projectId, params.implementationId);
  const queued = await db.query(
    `INSERT INTO public.forgia_implementation_job
       (id, organization_id, project_id, implementation_id, owner_id, kind, state, deadline_at, timeout_ms, resume_from_seq)
     VALUES ($1, $2, $3, $4, $5, $6, 'queued', now() + interval '30 days', $7, $8)
     ON CONFLICT (organization_id, implementation_id) WHERE state IN ('queued','running')
     DO NOTHING`,
    [
      params.jobId,
      params.orgId,
      params.projectId,
      params.implementationId,
      params.ownerId,
      params.kind,
      params.timeoutMs,
      params.resumeFromSeq ?? 0,
    ],
  );
  if (!queued.rowCount)
    fail(
      409,
      "Un’altra esecuzione è ancora in corso o in chiusura. Riprova tra pochi secondi.",
    );
}

export async function createImplementation(
  actor: string,
  projectId: string,
  input: ImplementationCreate,
) {
  const database = getDatabase();
  const implementationId = randomUUID();
  const tokenMap = new Map(
    (input.gitTokens ?? []).map((entry) => [entry.repositoryId, entry]),
  );

  // Step 1: Validate access, ticketing connection, repositories, AI selections, and policy snapshot.
  const prepared = await transaction(async (db) => {
    const orgId = await currentOrganizationId(db);
    const project = await authorizeProjectImplementationWrite(
      db,
      actor,
      projectId,
    );
    const ticketCtx = await ticketContext(
      db,
      actor,
      projectId,
      input.connectionId,
    );
    const selectedAi = input.ai ?? (await defaultAi(db, actor));
    const providers = [selectedAi.provider];
    for (const role of implementationRoleSchema.options) {
      const override = input.roleModels?.[role];
      if (override) providers.push(override.provider);
    }
    const connections = await selectedConnections(db, actor, providers);
    await interviewAi(db, actor, selectedAi);
    const validatedRoleModels: ImplementationDetail["roleModels"] = {};
    for (const role of implementationRoleSchema.options) {
      const override = input.roleModels?.[role];
      if (!override) continue;
      validatedRoleModels[role] = await interviewAi(db, actor, override);
    }

    const repos = (
      await db.query<{
        id: string;
        name: string;
        url_encrypted: Buffer;
        visibility: "public" | "private";
        username: string;
        token_encrypted: Buffer | null;
        reference_branch: string | null;
        revision: number;
      }>(
        `SELECT id, name, url_encrypted, visibility, username, token_encrypted,
                reference_branch, revision
         FROM forgia_repository
         WHERE project_id = $1 AND id = ANY($2::uuid[])
         ORDER BY lower(name), id`,
        [projectId, input.repositoryIds],
      )
    ).rows;
    if (repos.length !== input.repositoryIds.length) {
      fail(
        404,
        "Uno o più repository selezionati non appartengono al progetto.",
      );
    }
    const repoTargets = repos.map((repo) => {
      if (!repo.reference_branch) {
        fail(
          422,
          `Imposta prima un branch di riferimento per il repository "${repo.name}".`,
        );
      }
      const url = decryptValue(
        repo.url_encrypted,
        "git-url",
        `${orgId}:${repo.id}`,
      );
      let username = "";
      let token = "";
      if (repo.token_encrypted) {
        username = repo.username;
        token = decryptValue(
          repo.token_encrypted,
          "git-token",
          `${orgId}:${repo.id}`,
        );
      } else if (tokenMap.has(repo.id)) {
        const ephemeral = tokenMap.get(repo.id)!;
        username = ephemeral.username;
        token = ephemeral.token;
      } else if (repo.visibility === "private") {
        fail(
          422,
          `Inserisci un token Git temporaneo per clonare il repository privato "${repo.name}".`,
        );
      }
      return {
        id: repo.id,
        name: repo.name,
        baseBranch: repo.reference_branch,
        revision: repo.revision,
        url,
        username,
        token,
      };
    });

    const policy = await captureExclusionPolicy(
      db,
      projectId,
      input.repositoryIds,
    );
    const settings = await resolveEffectiveSettings(db, projectId);
    const timeoutMs = input.timeoutMs ?? settings.effective.timeoutMs;
    const maxReviewCycles =
      input.maxReviewCycles ?? settings.effective.maxReviewCycles;
    const branchName =
      input.branchName ??
      defaultImplementationBranchName(input.ticketId, implementationId);

    // Avoid remote work when already full. Only enqueueJob reserves a slot.
    await assertQueueCapacity(db, orgId, projectId, actor);
    return {
      orgId,
      ticketCtx,
      clientId: project.clientId,
      connections,
      providers,
      selectedAi: {
        provider: selectedAi.provider,
        model: selectedAi.model,
      },
      roleModels: validatedRoleModels,
      repoTargets,
      policy,
      timeoutMs,
      maxReviewCycles,
      workspaceRetentionDays:
        input.workspaceRetentionDays ??
        settings.effective.workspaceRetentionDays,
      artifactRetentionPushedDays:
        input.artifactRetentionPushedDays ??
        settings.effective.artifactRetentionPushedDays,
      artifactRetentionUnpushedDays:
        input.artifactRetentionUnpushedDays ??
        settings.effective.artifactRetentionUnpushedDays,
      branchName,
    };
  }, database);

  // Step 2: Fetch authoritative ticket snapshot outside DB transaction.
  const provider = ticketingProvider(prepared.ticketCtx.provider);
  const ticket = await provider.detail(prepared.ticketCtx, input.ticketId, {
    includeComments: true,
  });

  // Step 3: Clone isolated workspace for every selected repository (outside DB transaction).
  const clonedRepos: {
    id: string;
    identity: string;
    name: string;
    revision: number;
    baseBranch: string;
    baseCommit: string;
  }[] = [];
  try {
    for (const target of prepared.repoTargets) {
      const cloned = await cloneImplementationWorkspace({
        orgId: prepared.orgId,
        projectId,
        implementationId,
        repositoryId: target.id,
        url: target.url,
        username: target.username,
        token: target.token,
        baseBranch: target.baseBranch,
        branchName: prepared.branchName,
      });
      clonedRepos.push({
        id: target.id,
        identity: repositoryIdentity(repositoryUrl(target.url).identity),
        name: target.name,
        revision: target.revision,
        baseBranch: target.baseBranch,
        baseCommit: cloned.baseCommit,
      });
    }
  } catch (error) {
    await removeImplementationWorkspace(
      prepared.orgId,
      projectId,
      implementationId,
    ).catch(() => undefined);
    throw error;
  }

  // Step 4: Persist implementation, repo rows, initial brief & checkpoint, audit, and enqueue durable job.
  const jobId = randomUUID();
  const ticketSnapshot = {
    id: ticket.id,
    title: ticket.subject.slice(0, 500),
    description: (ticket.description ?? "").slice(0, 64_000),
    status: ticket.status.slice(0, 120),
    url: ticket.url || null,
    comments: (ticket.comments ?? []).slice(-20).map((comment) => ({
      author: comment.author.slice(0, 200),
      body: comment.body.slice(0, 16_000),
      ...(comment.createdAt ? { createdAt: comment.createdAt } : {}),
    })),
  };

  let readyToCommit = false;
  try {
    await transaction(async (db) => {
      await db.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
      await lockProjects(db);
      const project = await authorizeProjectImplementationWrite(
        db,
        actor,
        projectId,
      );
      if (project.clientId !== prepared.clientId)
        fail(
          409,
          "Il progetto o i suoi permessi sono stati modificati. Chiudi il modulo e aggiorna i dati prima di riprovare.",
        );
      if (
        !isDeepStrictEqual(
          prepared.connections,
          await selectedConnections(db, actor, prepared.providers),
        )
      )
        fail(409, "Il collegamento AI è cambiato. Aggiorna i dati.");
      await assertSystemCurrent(db, actor, prepared.ticketCtx);
      const ticketLink = await db.query(
        "SELECT id FROM forgia_ticketing_connection WHERE id=$1 AND project_id=$2 AND system_id=$3 AND revision=$4 FOR SHARE",
        [
          input.connectionId,
          projectId,
          prepared.ticketCtx.systemId,
          prepared.ticketCtx.connectionRevision,
        ],
      );
      if (!ticketLink.rowCount)
        fail(409, "Il collegamento ticketing è cambiato. Aggiorna i dati.");
      await assertBranchAvailable(
        db,
        {
          id: implementationId,
          project_id: projectId,
          connection_id: input.connectionId,
          external_ticket_id: ticket.id,
        },
        prepared.branchName,
      );
      const filteredPolicy = await captureImplementationPolicy(
        db,
        { organizationId: prepared.orgId, projectId, implementationId },
        prepared.policy,
      );
      await db.query(
        `INSERT INTO forgia_implementation (
           id, project_id, owner_id, connection_id, connection_revision, system_revision,
           external_ticket_id, ticket_snapshot, branch_name, state, current_phase,
           cycle_count, max_review_cycles, timeout_ms,
           workspace_retention_days, artifact_retention_pushed_days, artifact_retention_unpushed_days,
           default_provider, default_model, role_models, ai_exclusion_policy,
           use_project_knowledge, use_organization_knowledge
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8::jsonb, $9, 'queued', 'supervisor',
           0, $10, $11,
           $12, $13, $14,
           $15, $16, $17::jsonb, $18::jsonb,
           $19, $20
         )`,
        [
          implementationId,
          projectId,
          actor,
          input.connectionId,
          prepared.ticketCtx.connectionRevision,
          prepared.ticketCtx.revision,
          ticket.id,
          JSON.stringify(ticketSnapshot),
          prepared.branchName,
          prepared.maxReviewCycles,
          prepared.timeoutMs,
          prepared.workspaceRetentionDays,
          prepared.artifactRetentionPushedDays,
          prepared.artifactRetentionUnpushedDays,
          prepared.selectedAi.provider,
          prepared.selectedAi.model,
          JSON.stringify(prepared.roleModels),
          JSON.stringify(filteredPolicy),
          input.useProjectKnowledge,
          input.useOrganizationKnowledge,
        ],
      );
      for (const repo of clonedRepos) {
        const linked = await db.query(
          `INSERT INTO forgia_implementation_repo
             (id, implementation_id, repository_id, repository_name, repository_revision, base_branch, base_commit, head_commit, source_identity_hash)
           SELECT $1, $2, r.id, $4, r.revision, r.reference_branch, $7, $7, k.identity_hash
           FROM forgia_repository r JOIN public.forgia_repository_key k ON k.id = r.id
           WHERE r.id=$3 AND r.project_id=$8 AND k.organization_id=$9
             AND r.revision=$5 AND r.reference_branch=$6 AND k.identity_hash=$10`,
          [
            randomUUID(),
            implementationId,
            repo.id,
            repo.name,
            repo.revision,
            repo.baseBranch,
            repo.baseCommit,
            projectId,
            prepared.orgId,
            repo.identity,
          ],
        );
        if (!linked.rowCount)
          fail(
            409,
            "Il repository è cambiato durante la clonazione. Ricarica il progetto.",
          );
      }
      await appendImplementationMessage(db, {
        id: randomUUID(),
        implementationId,
        role: "user",
        cycle: 0,
        kind: "brief",
        content:
          input.instructions.trim() ||
          `Implementa il ticket: ${ticket.subject}`.slice(0, 12_000),
      });
      await appendImplementationCheckpoint(db, {
        id: randomUUID(),
        implementationId,
        jobId,
        cycle: 0,
        phase: "prepare",
        status: "completed",
        summary: `Workspace clonato per ${clonedRepos.length} repository sul branch ${prepared.branchName}.`,
        payload: {
          repositories: clonedRepos.map((r) => ({
            id: r.id,
            baseCommit: r.baseCommit,
          })),
        },
      });
      await projectAudit(
        db,
        actor,
        "project.implementation.created",
        projectId,
        {
          implementationId,
        },
      );
      await enqueueJob(db, {
        jobId,
        orgId: prepared.orgId,
        projectId,
        implementationId,
        ownerId: actor,
        kind: "initial",
        timeoutMs: prepared.timeoutMs,
      });
      readyToCommit = true;
    }, database);
  } catch (error) {
    // After COMMIT has been attempted, losing the acknowledgement does not
    // prove rollback. A committed job may already own the workspace.
    if (!readyToCommit)
      await removeImplementationWorkspace(
        prepared.orgId,
        projectId,
        implementationId,
      ).catch(() => undefined);
    throw error;
  }

  kickImplementationScheduler();
  return getImplementationDetail(
    actor,
    projectId,
    implementationId,
    prepared.orgId,
  );
}

async function enqueueOwnerJob(params: {
  actor: string;
  projectId: string;
  implementationId: string;
  revision: number;
  kind: "followup" | "resume";
  phase?: "supervisor";
  prepare: (
    db: PoolClient,
    row: StoredImplementationRow,
  ) => Promise<{
    resumeFromSeq: number;
  }>;
}) {
  const database = getDatabase();
  const jobId = randomUUID();
  const result = await transaction(async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
    const { orgId, row } = await lockOwnerImplementation(
      db,
      params.actor,
      params.projectId,
      params.implementationId,
      params.revision,
    );
    const activeJob = (
      await db.query<{ id: string }>(
        `SELECT id FROM public.forgia_implementation_job
         WHERE organization_id = $1 AND implementation_id = $2 AND state IN ('queued', 'running')
         LIMIT 1`,
        [orgId, params.implementationId],
      )
    ).rows[0];
    if (activeJob) {
      fail(
        409,
        "L’annullamento o l’esecuzione precedente è ancora in chiusura. Riprova tra pochi secondi.",
      );
    }
    const { resumeFromSeq } = await params.prepare(db, row);
    await db.query(
      "DELETE FROM forgia_implementation_cleanup WHERE implementation_id = $1",
      [params.implementationId],
    );
    await enqueueJob(db, {
      jobId,
      orgId,
      projectId: params.projectId,
      implementationId: params.implementationId,
      ownerId: params.actor,
      kind: params.kind,
      timeoutMs: row.timeout_ms,
      resumeFromSeq,
    });
    return { orgId };
  }, database);
  emitImplementationEvent(result.orgId, params.implementationId, {
    type: "state",
    state: "queued",
    ...(params.phase ? { phase: params.phase } : {}),
  });
  kickImplementationScheduler();
  return getImplementationDetail(
    params.actor,
    params.projectId,
    params.implementationId,
    result.orgId,
  );
}

export async function followupImplementation(
  actor: string,
  projectId: string,
  implementationId: string,
  input: Extract<ImplementationCommand, { action: "followup" }>,
) {
  return enqueueOwnerJob({
    actor,
    projectId,
    implementationId,
    revision: input.revision,
    kind: "followup",
    phase: "supervisor",
    prepare: async (db, row) => {
      if (
        row.state === "queued" ||
        row.state === "running" ||
        row.state === "pushing" ||
        row.state === "pushed" ||
        row.state === "uncertain"
      ) {
        fail(
          409,
          "Attendi il completamento o la riconciliazione prima di inviare un follow-up.",
        );
      }
      if (row.workspace_status !== "active") {
        fail(409, "Il workspace locale non è più disponibile.");
      }
      const { defaultProvider, defaultModel, roleModels } =
        await applyAiSelectionOverrides(db, actor, row, input);
      const seq = await appendImplementationMessage(db, {
        id: randomUUID(),
        implementationId,
        role: "user",
        cycle: row.cycle_count,
        kind: "followup",
        content: input.message,
      });
      await db.query(
        `UPDATE forgia_implementation
         SET state = 'queued', current_phase = 'supervisor',
             default_provider = $2, default_model = $3, role_models = $4::jsonb,
             cycle_count = 0, latest_review = NULL, last_error_code = NULL,
             workspace_expire_at = NULL, artifacts_expire_at = NULL,
             revision = revision + 1, updated_at = now()
         WHERE id = $1`,
        [
          implementationId,
          defaultProvider,
          defaultModel,
          JSON.stringify(roleModels),
        ],
      );
      await projectAudit(
        db,
        actor,
        "project.implementation.followup",
        projectId,
        { implementationId },
      );
      return { resumeFromSeq: seq };
    },
  });
}

export async function resumeImplementation(
  actor: string,
  projectId: string,
  implementationId: string,
  input: Extract<ImplementationCommand, { action: "resume" }>,
) {
  return enqueueOwnerJob({
    actor,
    projectId,
    implementationId,
    revision: input.revision,
    kind: "resume",
    prepare: async (db, row) => {
      if (
        row.state !== "paused" &&
        row.state !== "failed" &&
        row.state !== "cancelled"
      ) {
        fail(
          409,
          "Solo un’implementazione in pausa, fallita o annullata può essere ripresa.",
        );
      }
      if (row.workspace_status !== "active") {
        fail(409, "Il workspace locale non è più disponibile per la ripresa.");
      }
      const { defaultProvider, defaultModel, roleModels } =
        await applyAiSelectionOverrides(db, actor, row, input);
      const lastSeq = (
        await db.query<{ seq: number }>(
          "SELECT coalesce(max(seq), 0)::int AS seq FROM forgia_implementation_checkpoint WHERE implementation_id = $1",
          [implementationId],
        )
      ).rows[0]!.seq;
      await db.query(
        `UPDATE forgia_implementation
         SET state = 'queued',
             default_provider = $2, default_model = $3, role_models = $4::jsonb,
             last_error_code = NULL, workspace_expire_at = NULL, artifacts_expire_at = NULL,
             revision = revision + 1, updated_at = now()
         WHERE id = $1`,
        [
          implementationId,
          defaultProvider,
          defaultModel,
          JSON.stringify(roleModels),
        ],
      );
      await appendImplementationMessage(db, {
        id: randomUUID(),
        implementationId,
        role: "system",
        cycle: row.cycle_count,
        kind: "status",
        content: `Ripresa richiesta dal checkpoint #${lastSeq}.`,
      });
      await projectAudit(
        db,
        actor,
        "project.implementation.resumed",
        projectId,
        { implementationId },
      );
      return { resumeFromSeq: lastSeq };
    },
  });
}

export async function cancelImplementation(
  actor: string,
  projectId: string,
  implementationId: string,
  revision: number,
) {
  const database = getDatabase();
  const res = await transaction(async (db) => {
    const { orgId, row } = await lockOwnerImplementation(
      db,
      actor,
      projectId,
      implementationId,
      revision,
    );
    if (
      row.state === "pushed" ||
      row.state === "pushing" ||
      row.state === "uncertain"
    ) {
      fail(
        409,
        "Non è possibile annullare un’implementazione durante o dopo il push.",
      );
    }
    await db.query(
      `UPDATE forgia_implementation
       SET state = 'cancelled', last_error_code = 'cancelled',
           workspace_expire_at = NULL,
           artifacts_expire_at = CASE
             WHEN artifact_retention_unpushed_days > 0 THEN now() + make_interval(days => artifact_retention_unpushed_days)
             ELSE NULL
           END,
           revision = revision + 1, updated_at = now()
       WHERE id = $1`,
      [implementationId],
    );
    await appendImplementationMessage(db, {
      id: randomUUID(),
      implementationId,
      role: "system",
      cycle: row.cycle_count,
      kind: "status",
      content:
        "Implementazione annullata dall’utente. Workspace e checkpoint sono conservati.",
    });
    await projectAudit(
      db,
      actor,
      "project.implementation.cancelled",
      projectId,
      { implementationId },
    );
    const cancelled = await db.query<{ lease_token: string | null }>(
      `UPDATE public.forgia_implementation_job
     SET cancel_requested = true,
         state = CASE WHEN state = 'queued' THEN 'cancelled' ELSE state END,
         finished_at = CASE WHEN state = 'queued' THEN now() ELSE finished_at END,
         updated_at = now()
     WHERE organization_id = $1 AND implementation_id = $2 AND state IN ('queued', 'running') RETURNING lease_token`,
      [orgId, implementationId],
    );
    return { orgId, token: cancelled.rows[0]?.lease_token };
  }, database);
  const stepId = res.token ? activeStepIdForLease(res.token) : undefined;
  if (stepId) await abortImplStep(stepId);
  emitImplementationEvent(res.orgId, implementationId, {
    type: "state",
    state: "cancelled",
  });
  return getImplementationDetail(actor, projectId, implementationId, res.orgId);
}

export async function updateImplementationBranch(
  actor: string,
  projectId: string,
  implementationId: string,
  input: Extract<ImplementationCommand, { action: "updateBranch" }>,
) {
  const database = getDatabase();
  const orgId = await transaction(async (db) => {
    const { orgId: currentOrg, row } = await lockOwnerImplementation(
      db,
      actor,
      projectId,
      implementationId,
      input.revision,
    );
    if (
      row.state === "running" ||
      row.state === "queued" ||
      row.state === "pushing" ||
      row.state === "pushed" ||
      row.state === "uncertain"
    ) {
      fail(
        409,
        "Non è possibile rinominare il branch mentre è in corso o già pubblicato.",
      );
    }
    await assertBranchAvailable(db, row, input.branchName);
    const pushedCount = (
      await db.query<{ cnt: number }>(
        "SELECT count(*)::int AS cnt FROM forgia_implementation_repo WHERE implementation_id = $1 AND push_state = 'pushed'",
        [implementationId],
      )
    ).rows[0]!.cnt;
    if (pushedCount > 0) {
      fail(
        409,
        "Uno o più repository sono già stati pubblicati con il branch attuale.",
      );
    }
    const repoIds = (
      await db.query<{
        repository_id: string | null;
        workspace_generation: string | null;
      }>(
        "SELECT repository_id,workspace_generation FROM forgia_implementation_repo WHERE implementation_id = $1",
        [implementationId],
      )
    ).rows;
    const renamed: { wsDir: string; previousBranch: string }[] = [];
    try {
      for (const repo of repoIds) {
        if (!repo.repository_id) continue;
        const wsDir = implementationWorkspacePath(
          currentOrg,
          projectId,
          implementationId,
          repo.repository_id,
          repo.workspace_generation,
        );
        if (await workspaceExists(wsDir)) {
          await switchWorkspaceBranch(wsDir, input.branchName);
          renamed.push({ wsDir, previousBranch: row.branch_name });
        }
      }
    } catch (error) {
      for (const entry of renamed) {
        await switchWorkspaceBranch(entry.wsDir, entry.previousBranch).catch(
          () => undefined,
        );
      }
      throw error;
    }
    await db.query(
      "UPDATE forgia_implementation SET branch_name = $2, revision = revision + 1, updated_at = now() WHERE id = $1",
      [implementationId, input.branchName],
    );
    await projectAudit(
      db,
      actor,
      "project.implementation.branch.updated",
      projectId,
      { implementationId },
    );
    return currentOrg;
  }, database);

  return getImplementationDetail(actor, projectId, implementationId, orgId);
}

export async function deleteImplementation(
  actor: string,
  projectId: string,
  implementationId: string,
  revision: number,
) {
  const database = getDatabase();
  const stepId = await transaction(async (db) => {
    const { orgId: currentOrg, row } = await lockOwnerImplementation(
      db,
      actor,
      projectId,
      implementationId,
      revision,
    );
    if (row.state === "running" || row.state === "pushing") {
      fail(
        409,
        "Annulla o attendi il termine dell’operazione in corso prima di eliminare.",
      );
    }
    // Internal delete only (VIN-001): never touches remote Git branches or tickets.
    // DB trigger forgia_implementation_cleanup_on_delete queues workspace/session/artifact cleanup.
    await db.query("DELETE FROM forgia_implementation WHERE id = $1", [
      implementationId,
    ]);
    await projectAudit(db, actor, "project.implementation.deleted", projectId, {
      implementationId,
    });
    const token = (
      await db.query<{ lease_token: string }>(
        "SELECT lease_token FROM public.forgia_implementation_job WHERE organization_id=$1 AND implementation_id=$2 AND state='running' FOR UPDATE",
        [currentOrg, implementationId],
      )
    ).rows[0]?.lease_token;
    await db.query(
      `UPDATE public.forgia_implementation_job
       SET cancel_requested=true, state='cancelled', finished_at=now(),
           lease_token=NULL, lease_expires_at=NULL, updated_at=now()
       WHERE organization_id=$1 AND implementation_id=$2 AND state IN ('queued','running')`,
      [currentOrg, implementationId],
    );
    return token ? activeStepIdForLease(token) : undefined;
  }, database);
  if (stepId) await abortImplStep(stepId);
  return { ok: true as const };
}

export async function getImplementationDiff(
  actor: string,
  projectId: string,
  implementationId: string,
  repositoryId: string,
) {
  const info = await transaction(async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const orgId = await currentOrganizationId(db);
    const row = await readImplementationRow(
      db,
      actor,
      projectId,
      implementationId,
    );
    const repo = (
      await db.query<{
        id: string;
        repository_name: string;
        has_diff_artifact: boolean;
        diff_artifact_id: string | null;
        diff_stats: { diffDigest?: string; artifactExpired?: boolean } | null;
      }>(
        `SELECT id, repository_name, has_diff_artifact,diff_artifact_id, diff_stats
         FROM forgia_implementation_repo
         WHERE implementation_id = $1 AND (repository_id = $2 OR id = $2)`,
        [implementationId, repositoryId],
      )
    ).rows[0];
    if (!repo) fail(404, "Repository dell’implementazione non trovato.");
    return { orgId, branchName: row.branch_name, repo };
  });
  if (info.repo.diff_stats?.artifactExpired)
    fail(410, "La patch è scaduta ed è stata rimossa.");
  if (!info.repo.has_diff_artifact) {
    return {
      repositoryName: info.repo.repository_name,
      branchName: info.branchName,
      stats: info.repo.diff_stats,
      diff: "",
    };
  }
  const diff = await readEncryptedDiffArtifact(
    info.orgId,
    implementationId,
    info.repo.id,
    info.repo.diff_artifact_id,
  );
  if (
    info.repo.diff_stats?.diffDigest &&
    info.repo.diff_stats.diffDigest !== diffDigest(diff)
  ) {
    fail(409, "Il diff è cambiato. Ricarica l’implementazione.");
  }
  return {
    repositoryName: info.repo.repository_name,
    branchName: info.branchName,
    stats: info.repo.diff_stats,
    diff,
  };
}

export async function getProjectImplementationSettings(
  actor: string,
  projectId: string,
) {
  return transaction(async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await authorizeProjectImplementationRead(db, actor, projectId);
    return resolveEffectiveSettings(db, projectId);
  });
}

export async function updateProjectImplementationSettings(
  actor: string,
  projectId: string,
  input: ImplementationProjectSettingsInput,
) {
  return transaction(async (db) => {
    await lockProjects(db);
    await authorizeProjectImplementationWrite(db, actor, projectId);
    const existing = (
      await db.query<{ revision: number }>(
        "SELECT revision FROM forgia_implementation_project_settings WHERE project_id = $1 FOR UPDATE",
        [projectId],
      )
    ).rows[0];
    if (
      input.revision !== undefined &&
      (existing?.revision ?? 0) !== input.revision
    ) {
      fail(409, "Le impostazioni sono cambiate. Ricarica prima di salvare.");
    }
    await db.query(
      `INSERT INTO forgia_implementation_project_settings (
         project_id, timeout_ms, max_review_cycles, workspace_retention_days,
         artifact_retention_pushed_days, artifact_retention_unpushed_days,
         revision, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, 1, now())
       ON CONFLICT (project_id) DO UPDATE SET
         timeout_ms = EXCLUDED.timeout_ms,
         max_review_cycles = EXCLUDED.max_review_cycles,
         workspace_retention_days = EXCLUDED.workspace_retention_days,
         artifact_retention_pushed_days = EXCLUDED.artifact_retention_pushed_days,
         artifact_retention_unpushed_days = EXCLUDED.artifact_retention_unpushed_days,
         revision = forgia_implementation_project_settings.revision + 1,
         updated_at = now()`,
      [
        projectId,
        input.timeoutMs,
        input.maxReviewCycles,
        input.workspaceRetentionDays,
        input.artifactRetentionPushedDays,
        input.artifactRetentionUnpushedDays,
      ],
    );
    await projectAudit(
      db,
      actor,
      "project.implementation.settings.updated",
      projectId,
      {},
    );
    return resolveEffectiveSettings(db, projectId);
  });
}
