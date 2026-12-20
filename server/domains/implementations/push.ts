import { implementationPolicyCurrent } from "./file-policy";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { getDatabase, transaction } from "../../lib/database";
import { recordDiagnostic } from "../audit/diagnostics";
import {
  publicationSources,
  publicationCredentials,
} from "./publication-source";
import {
  reserveRepositoryActivity,
  releaseRepositoryActivity,
} from "../repositories/service";
import { fail } from "../../lib/security";
import { projectAudit } from "../projects/policy";
import {
  implementationWorkspacePath,
  pushWorkspaceBranch,
  verifyRemoteBranch,
} from "../repositories/git-workspace";
import { prepareReviewedPublication } from "./review";
import { hasPatchEvidence } from "./patch-check";
import {
  appendImplementationMessage,
  appendImplementationCheckpoint,
  getImplementationDetail,
  lockOwnerImplementation,
  type StoredImplementationRepoRow,
} from "./store";
import { emitImplementationEvent } from "./events";
import {
  implementationErrorMessage,
  type ImplementationCommand,
} from "../../../shared/schemas/implementations";

async function markPushUncertain(
  database: ReturnType<typeof getDatabase>,
  actor: string,
  projectId: string,
  implementationId: string,
  repoRowId: string,
  repositoryId: string | null,
) {
  await transaction(async (db) => {
    await db.query(
      `UPDATE forgia_implementation_repo
       SET push_state = 'uncertain', last_error_code = 'git-push-uncertain'
       WHERE id = $1`,
      [repoRowId],
    );
    await db.query(
      `UPDATE forgia_implementation
       SET state = 'uncertain', last_error_code = 'git-push-uncertain',
           revision = revision + 1, updated_at = now()
       WHERE id = $1`,
      [implementationId],
    );
    await projectAudit(
      db,
      actor,
      "project.implementation.push.failed",
      projectId,
      { implementationId, repositoryId: repositoryId ?? undefined },
    );
  }, database);
}

export async function pushImplementation(
  actor: string,
  projectId: string,
  implementationId: string,
  input: Extract<ImplementationCommand, { action: "push" }>,
) {
  const database = getDatabase();
  const tokenMap = new Map(
    (input.gitTokens ?? []).map((item) => [item.repositoryId, item]),
  );

  const checkPolicy = async (db: PoolClient, organizationId: string) => {
    if (
      !(await implementationPolicyCurrent(db, {
        organizationId,
        projectId,
        implementationId,
      }))
    )
      fail(
        409,
        "Le esclusioni AI sono cambiate. Avvia una nuova implementazione.",
      );
  };
  // Step 1: Lock and transition implementation to pushing (ADR-0003).
  const initial = await transaction(async (db) => {
    const { orgId, row } = await lockOwnerImplementation(
      db,
      actor,
      projectId,
      implementationId,
      input.revision,
    );
    if (row.state !== "ready_for_review") {
      fail(409, "L’implementazione non è pronta per il push.");
    }
    if (row.pending_push) {
      fail(
        409,
        "È presente un push con esito incerto. Riconcilia prima l’operazione in sospeso.",
      );
    }
    if (row.workspace_status !== "active") {
      fail(409, "Il workspace locale non è disponibile per il push.");
    }
    const repos = (
      await db.query<StoredImplementationRepoRow>(
        "SELECT * FROM forgia_implementation_repo WHERE implementation_id = $1 ORDER BY lower(repository_name), id",
        [implementationId],
      )
    ).rows;
    const targets = repos.filter((repo) => repo.push_state !== "pushed");
    if (!targets.length) {
      fail(409, "Tutti i repository sono già stati pubblicati.");
    }
    await publicationSources(db, orgId, projectId, implementationId, targets);
    await checkPolicy(db, orgId);
    if (!(await hasPatchEvidence(db, implementationId, targets))) {
      fail(409, implementationErrorMessage("patch-check-failed"));
    }
    const branchName = input.branchName ?? row.branch_name;
    const hasAnyPushed = repos.some((repo) => repo.push_state === "pushed");
    if (hasAnyPushed && branchName !== row.branch_name) {
      fail(
        409,
        "Non è possibile rinominare il branch dopo che un repository è già stato pubblicato.",
      );
    }
    await db.query(
      `UPDATE forgia_implementation
       SET state = 'pushing', current_phase = 'push', branch_name = $2,
           revision = revision + 1, last_error_code = NULL, updated_at = now()
       WHERE id = $1`,
      [implementationId, branchName],
    );
    await projectAudit(
      db,
      actor,
      "project.implementation.push.started",
      projectId,
      { implementationId },
    );
    return { orgId, row, targets, branchName };
  }, database);

  emitImplementationEvent(initial.orgId, implementationId, {
    type: "state",
    state: "pushing",
    phase: "push",
  });

  const commitMessage =
    input.commitMessage?.trim() ||
    `ForgIA: ${initial.row.ticket_snapshot.title}`.slice(0, 240);

  let anyUncertain = false;
  let lastPushError: string | null = null;

  // Step 2: Push each target repo with its own durable pre-write checkpoint (ADR-0003).
  // Validate every pending repository before the first irreversible remote effect.
  const prepared = await prepareReviewedPublication(
    initial.orgId,
    projectId,
    implementationId,
    initial.targets,
    initial.branchName,
    commitMessage,
  );
  if (prepared.errorCode) {
    lastPushError = prepared.errorCode;
    await transaction(async (db) => {
      await db.query(
        `UPDATE forgia_implementation_repo
         SET push_state = 'failed', last_error_code = $2,
             diff_stats = CASE WHEN $2 = 'review-invalid' THEN NULL ELSE diff_stats END,
             has_diff_artifact = CASE WHEN $2 = 'review-invalid' THEN false ELSE has_diff_artifact END
         WHERE id = $1`,
        [prepared.repo.id, prepared.errorCode],
      );
      await projectAudit(
        db,
        actor,
        "project.implementation.push.failed",
        projectId,
        {
          implementationId,
          repositoryId: prepared.repo.repository_id ?? undefined,
        },
      );
    }, database);
  }

  let expectedRevision = initial.row.revision + 1;
  async function lockActivePush(db: PoolClient) {
    const { row } = await lockOwnerImplementation(
      db,
      actor,
      projectId,
      implementationId,
      expectedRevision,
    );
    if (row.state !== "pushing" || row.branch_name !== initial.branchName)
      fail(409, "L’operazione di push non è più attiva.");
    await checkPolicy(db, initial.orgId);
    return row;
  }

  for (const target of initial.targets) {
    if (!prepared.commits || !target.repository_id) break;
    const commitSha = prepared.commits.get(target.id)!;
    const wsDir = implementationWorkspacePath(
      initial.orgId,
      projectId,
      implementationId,
      target.repository_id,
      target.workspace_generation,
    );
    let pendingWritten = false;
    let lease: string | undefined;
    try {
      const creds = await transaction(async (db) => {
        const current = await lockActivePush(db);
        if (current.pending_push) {
          fail(409, "L’operazione di push non è più attiva.");
        }
        const transient = tokenMap.get(target.repository_id!);
        const resolved = await publicationCredentials(
          db,
          initial.orgId,
          projectId,
          implementationId,
          target,
          transient,
        );
        // Covers discovery (30 s) and the bounded single-ref push (120 s).
        lease = await reserveRepositoryActivity(db, target.repository_id!, 180);
        const check = target.diff_stats?.patchCheck;
        if (check) {
          // The commit message is supplied at approval time. Bind the verified
          // tree to the actual SHA before any remote write, including a retry.
          await appendImplementationCheckpoint(db, {
            id: randomUUID(),
            implementationId,
            jobId: check.jobId,
            cycle: current.cycle_count,
            phase: "snapshot",
            status: "completed",
            summary: "Albero della patch associato al commit di pubblicazione.",
            payload: { commitSha, check },
          });
        }
        await db.query(
          `UPDATE forgia_implementation
           SET pending_push = $2::jsonb, updated_at = now()
           WHERE id = $1`,
          [
            implementationId,
            JSON.stringify({
              repositoryId: target.repository_id,
              branchName: initial.branchName,
              commitSha,
              startedAt: new Date().toISOString(),
            }),
          ],
        );
        await db.query(
          `UPDATE forgia_implementation_repo
           SET push_state = 'pushing', head_commit = $2, last_error_code = NULL
           WHERE id = $1`,
          [target.id, commitSha],
        );
        return resolved;
      }, database);
      pendingWritten = true;

      // Create the remote ref outside the transaction, after committing pending_push.
      const outcome = await pushWorkspaceBranch({
        implementationId,
        repositoryId: target.repository_id,
        workspaceDir: wsDir,
        url: creds.url,
        username: creds.username,
        token: creds.token,
        branchName: initial.branchName,
        commitSha,
        authorize: () =>
          transaction(async (db) => {
            const current = await lockActivePush(db);
            if (
              current.pending_push?.commitSha !== commitSha ||
              current.pending_push.repositoryId !== target.repository_id ||
              current.pending_push.branchName !== initial.branchName
            )
              return false;
            await publicationSources(
              db,
              initial.orgId,
              projectId,
              implementationId,
              [target],
            );
            const renewed = await db.query(
              "UPDATE forgia_repository_activity SET expires_at=clock_timestamp()+interval '150 seconds' WHERE repository_id=$1 AND lease_id=$2 AND expires_at>clock_timestamp()",
              [target.repository_id, lease],
            );
            return renewed.rowCount === 1;
          }, database),
      });

      if (outcome.outcome === "pushed") {
        await transaction(async (db) => {
          await db.query(
            `UPDATE forgia_implementation_repo
             SET push_state = 'pushed', pushed_branch = $2, pushed_commit = $3,
                 pushed_at = now(), last_error_code = NULL
             WHERE id = $1`,
            [target.id, initial.branchName, commitSha],
          );
          await db.query(
            `UPDATE forgia_implementation
             SET pending_push = NULL, revision = revision + 1, updated_at = now()
             WHERE id = $1`,
            [implementationId],
          );
          await appendImplementationMessage(db, {
            id: randomUUID(),
            implementationId,
            role: "system",
            cycle: initial.row.cycle_count,
            kind: "status",
            content: `Branch ${initial.branchName} pubblicato su ${target.repository_name} (${commitSha.slice(0, 10)}).`,
          });
        }, database);
        expectedRevision += 1;
      } else if (outcome.outcome === "uncertain") {
        anyUncertain = true;
        await markPushUncertain(
          database,
          actor,
          projectId,
          implementationId,
          target.id,
          target.repository_id,
        );
        // Stop pushing remaining repos until uncertain state is reconciled (ADR-0003).
        break;
      } else {
        lastPushError = outcome.errorCode;
        await transaction(async (db) => {
          await db.query(
            `UPDATE forgia_implementation_repo
             SET push_state = 'failed', last_error_code = $2
             WHERE id = $1`,
            [target.id, outcome.errorCode],
          );
          await db.query(
            `UPDATE forgia_implementation
             SET pending_push = NULL, last_error_code = $2,
                 revision = revision + 1, updated_at = now()
             WHERE id = $1`,
            [implementationId, outcome.errorCode],
          );
          await projectAudit(
            db,
            actor,
            "project.implementation.push.failed",
            projectId,
            {
              implementationId,
              repositoryId: target.repository_id ?? undefined,
            },
          );
        }, database);
        break;
      }
    } catch {
      if (pendingWritten) {
        anyUncertain = true;
        await markPushUncertain(
          database,
          actor,
          projectId,
          implementationId,
          target.id,
          target.repository_id,
        );
      } else {
        lastPushError = "git-push-failed";
        await transaction(async (db) => {
          await db.query(
            `UPDATE forgia_implementation_repo
             SET push_state = 'failed', last_error_code = 'git-push-failed'
             WHERE id = $1`,
            [target.id],
          );
          await db.query(
            `UPDATE forgia_implementation
             SET last_error_code = 'git-push-failed',
                 revision = revision + 1, updated_at = now()
             WHERE id = $1 AND state = 'pushing'`,
            [implementationId],
          );
          await projectAudit(
            db,
            actor,
            "project.implementation.push.failed",
            projectId,
            {
              implementationId,
              repositoryId: target.repository_id ?? undefined,
            },
          );
        }, database);
      }
      break;
    } finally {
      if (lease)
        await releaseRepositoryActivity(target.repository_id, lease).catch(() =>
          recordDiagnostic({
            source: "server",
            kind: "handled",
            event: "git-impl-lease-release-failed",
            referenceId: implementationId,
            operation: {
              area: "git",
              name: "git.impl.release",
              targetType: "repository",
              targetId: target.repository_id!,
            },
          }),
        );
    }
  }

  // Step 3: Settle final state and schedule workspace cleanup only if ALL repos are pushed.
  if (!anyUncertain) {
    await transaction(async (db) => {
      const repos = (
        await db.query<{ push_state: string }>(
          "SELECT push_state FROM forgia_implementation_repo WHERE implementation_id = $1",
          [implementationId],
        )
      ).rows;
      const allPushed = repos.every((repo) => repo.push_state === "pushed");
      const nextState = allPushed ? "pushed" : "ready_for_review";
      const updated = (
        await db.query<{ workspace_retention_days: number }>(
          `UPDATE forgia_implementation
           SET state = $2,
               current_phase = $3,
               last_error_code = $4,
               latest_review = CASE WHEN $4='review-invalid' THEN NULL ELSE latest_review END,
               workspace_status = CASE
                 WHEN $2 = 'pushed' AND workspace_retention_days = 0 THEN 'pending_cleanup'
                 ELSE workspace_status
               END,
               workspace_expire_at = CASE
                 WHEN $2 = 'pushed' AND workspace_retention_days = 0 THEN now()
                 WHEN $2 = 'pushed' AND workspace_retention_days > 0 THEN now() + make_interval(days => workspace_retention_days)
                 ELSE workspace_expire_at
               END,
               artifacts_expire_at = CASE
                 WHEN $2 = 'pushed' AND artifact_retention_pushed_days > 0 THEN now() + make_interval(days => artifact_retention_pushed_days)
                 WHEN $2 = 'pushed' THEN NULL
                 ELSE artifacts_expire_at
               END,
               revision = revision + 1,
               updated_at = now()
           WHERE id = $1
           RETURNING workspace_retention_days`,
          [
            implementationId,
            nextState,
            allPushed ? "done" : "awaiting_user",
            allPushed ? null : lastPushError,
          ],
        )
      ).rows[0]!;
      if (allPushed) {
        if (updated.workspace_retention_days === 0) {
          await db.query(
            `INSERT INTO forgia_implementation_cleanup
               (implementation_id, project_id, clean_workspace, clean_session, clean_artifacts, requested_at, next_attempt_at)
             VALUES ($1, $2, true, false, false, now(), now())
             ON CONFLICT (implementation_id) DO UPDATE SET
               clean_workspace = true, next_attempt_at = now()`,
            [implementationId, projectId],
          );
        }
        await projectAudit(
          db,
          actor,
          "project.implementation.push.completed",
          projectId,
          { implementationId },
        );
      }
    }, database);
  }

  const orgId = initial.orgId;
  const detail = await getImplementationDetail(
    actor,
    projectId,
    implementationId,
    orgId,
  );
  emitImplementationEvent(initial.orgId, implementationId, {
    type: "state",
    state: detail.state,
    phase: detail.currentPhase,
  });
  return detail;
}

export async function reconcileImplementationPush(
  actor: string,
  projectId: string,
  implementationId: string,
  input: Extract<ImplementationCommand, { action: "reconcile" }>,
) {
  const database = getDatabase();
  const context = await transaction(async (db) => {
    const { orgId, row } = await lockOwnerImplementation(
      db,
      actor,
      projectId,
      implementationId,
      input.revision,
    );
    if (row.state !== "uncertain") {
      fail(409, "Non ci sono push in stato incerto da riconciliare.");
    }
    if (
      row.pending_push &&
      row.pending_push.repositoryId !== input.repositoryId
    ) {
      fail(409, "Riconcilia prima il repository con il push in sospeso.");
    }
    const repoRow = (
      await db.query<StoredImplementationRepoRow>(
        "SELECT * FROM forgia_implementation_repo WHERE implementation_id = $1 AND repository_id = $2",
        [implementationId, input.repositoryId],
      )
    ).rows[0];
    if (!repoRow || repoRow.push_state !== "uncertain") {
      fail(404, "Repository in stato incerto non trovato.");
    }
    const creds =
      input.outcome === "pushed"
        ? await publicationCredentials(
            db,
            orgId,
            projectId,
            implementationId,
            repoRow,
            input.gitToken,
          )
        : null;
    return { orgId, row, repoRow, creds };
  }, database);

  let verifiedCommit: string | null = null;
  if (input.outcome === "pushed" && context.creds) {
    verifiedCommit = await verifyRemoteBranch({
      url: context.creds.url,
      username: context.creds.username,
      token: context.creds.token,
      branchName: context.row.branch_name,
    });
    if (!verifiedCommit) {
      fail(
        409,
        "Il branch non risulta presente sul repository remoto. Verifica prima di riconciliare come pubblicato.",
      );
    }
    const pending = context.row.pending_push;
    if (
      !pending ||
      pending.branchName !== context.row.branch_name ||
      verifiedCommit !== pending.commitSha
    ) {
      fail(
        409,
        "Il commit presente sul branch remoto non corrisponde al push in sospeso. Verifica manualmente il repository remoto.",
      );
    }
  }

  await transaction(async (db) => {
    const { row } = await lockOwnerImplementation(
      db,
      actor,
      projectId,
      implementationId,
      input.revision,
    );
    if (input.outcome === "pushed") {
      await publicationSources(db, context.orgId, projectId, implementationId, [
        context.repoRow,
      ]);
      await db.query(
        `UPDATE forgia_implementation_repo
         SET push_state = 'pushed', pushed_branch = $2, pushed_commit = $3,
             pushed_at = now(), last_error_code = NULL
         WHERE id = $1`,
        [
          context.repoRow.id,
          row.branch_name,
          verifiedCommit ?? context.repoRow.head_commit,
        ],
      );
    } else {
      await db.query(
        `UPDATE forgia_implementation_repo
         SET push_state = 'pending', last_error_code = NULL
         WHERE id = $1`,
        [context.repoRow.id],
      );
    }
    const allRepos = (
      await db.query<{ push_state: string }>(
        "SELECT push_state FROM forgia_implementation_repo WHERE implementation_id = $1",
        [implementationId],
      )
    ).rows;
    const allPushed = allRepos.every((r) => r.push_state === "pushed");
    const updated = (
      await db.query<{ workspace_retention_days: number }>(
        `UPDATE forgia_implementation
         SET pending_push = NULL,
             state = $2,
             current_phase = $3,
             last_error_code = NULL,
             workspace_status = CASE
               WHEN $2 = 'pushed' AND workspace_retention_days = 0 THEN 'pending_cleanup'
               ELSE workspace_status
             END,
             workspace_expire_at = CASE
               WHEN $2 = 'pushed' AND workspace_retention_days = 0 THEN now()
               WHEN $2 = 'pushed' AND workspace_retention_days > 0 THEN now() + make_interval(days => workspace_retention_days)
               ELSE workspace_expire_at
             END,
             artifacts_expire_at = CASE
               WHEN $2 = 'pushed' AND artifact_retention_pushed_days > 0 THEN now() + make_interval(days => artifact_retention_pushed_days)
               WHEN $2 = 'pushed' THEN NULL
               ELSE artifacts_expire_at
             END,
             revision = revision + 1,
             updated_at = now()
         WHERE id = $1
         RETURNING workspace_retention_days`,
        [
          implementationId,
          allPushed ? "pushed" : "ready_for_review",
          allPushed ? "done" : "awaiting_user",
        ],
      )
    ).rows[0]!;
    if (allPushed && updated.workspace_retention_days === 0) {
      await db.query(
        `INSERT INTO forgia_implementation_cleanup
           (implementation_id, project_id, clean_workspace, clean_session, clean_artifacts, requested_at, next_attempt_at)
         VALUES ($1, $2, true, false, false, now(), now())
         ON CONFLICT (implementation_id) DO UPDATE SET
           clean_workspace = true, next_attempt_at = now()`,
        [implementationId, projectId],
      );
    }
    await appendImplementationMessage(db, {
      id: randomUUID(),
      implementationId,
      role: "system",
      cycle: row.cycle_count,
      kind: "status",
      content:
        input.outcome === "pushed"
          ? `Riconciliato come pubblicato: ${row.branch_name} verificato su ${context.repoRow.repository_name}.`
          : `Riconciliato come non pubblicato su ${context.repoRow.repository_name}: pronto per un nuovo tentativo esplicito.`,
    });
    await projectAudit(
      db,
      actor,
      "project.implementation.reconciled",
      projectId,
      {
        implementationId,
        repositoryId: input.repositoryId,
      },
    );
  }, database);

  const detail = await getImplementationDetail(
    actor,
    projectId,
    implementationId,
    context.orgId,
  );
  emitImplementationEvent(context.orgId, implementationId, {
    type: "state",
    state: detail.state,
    phase: detail.currentPhase,
  });
  return detail;
}
