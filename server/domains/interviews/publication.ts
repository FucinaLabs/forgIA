import { recordDiagnostic } from "../audit/diagnostics";
import { failureCategory } from "../audit/failure";
import { releaseRuntimeSession } from "./preview";
import { randomUUID } from "node:crypto";
import {
  currentOrganizationId,
  getDatabase,
  transaction,
} from "../../lib/database";
import { fail } from "../../lib/security";
import { lockProjects, projectAudit } from "../projects/policy";
import { ticketingProvider } from "../ticketing/registry";
import { repositoryMetadata, assertSources } from "./repositories";
import { TicketWriteFailure } from "../ticketing/http";
import type pg from "pg";
import type { InterviewCommand } from "../../../shared/schemas/saved-interviews";
import type { Ticket } from "../../../shared/schemas/ticketing";
import { deleteEncryptedInterviewDir } from "./attachment-storage";
import {
  authorize,
  ticketContext,
  readInterview,
  assertVersion,
  getInterview,
} from "./store";

function formatProposalDescription(item: {
  description: string;
  criteria: string[];
  openQuestions?: string[];
}) {
  return [
    item.description,
    "",
    ...item.criteria.map((criterion) => `- [ ] ${criterion}`),
    ...(item.openQuestions?.length
      ? [
          "",
          "## Punti aperti",
          ...item.openQuestions.map((question) => `- ${question}`),
        ]
      : []),
  ].join("\n");
}
function formatConsolidatedDescription(proposal: {
  description: string;
  criteria: string[];
  openQuestions?: string[];
  additionalTickets?: {
    title: string;
    description: string;
    criteria: string[];
    openQuestions?: string[];
  }[];
}) {
  const parts = [formatProposalDescription(proposal)];
  if (proposal.additionalTickets?.length) {
    parts.push("", "## Sotto-task");
    for (const [index, child] of proposal.additionalTickets.entries()) {
      parts.push(
        "",
        `### ${index + 1}. ${child.title}`,
        "",
        formatProposalDescription(child),
      );
    }
  }
  return parts.join("\n");
}

export async function publishInterview(
  actor: string,
  projectId: string,
  id: string,
  revision: number,
  retry = false,
  reconciliation?: Extract<
    InterviewCommand,
    { action: "publish" }
  >["reconciliation"],
) {
  const started = Date.now();
  const database = getDatabase(),
    execution = randomUUID();
  let wasUncertain = false;
  let publicationProvider = "unknown";
  let currentStep = "prepare";
  let currentAttempt = 0;
  let created: Ticket[] = [];
  let pending: number | undefined;
  await transaction(async (db) => {
    await lockProjects(db);
    const row = await readInterview(db, actor, projectId, id);
    assertVersion(row, revision);
    if (
      !(row.state === "proposal" || (retry && row.state === "uncertain")) ||
      row.output?.reply.kind !== "proposal" ||
      row.output.contextDirty ||
      (row.output.pendingContext && !!row.draftAnswer)
    )
      fail(409, "La proposta non è pronta per la pubblicazione.");
    wasUncertain = row.state === "uncertain";
    created = [...(row.output.publishedTickets ?? [])];
    pending = row.output.pendingPublication;
    if (wasUncertain && row.output.publicationVersion !== 1)
      pending ??= created.length;
    if (pending !== undefined && !reconciliation)
      fail(
        409,
        "Verifica l’operazione incerta: indica il ticket trovato oppure conferma che non è stata applicata.",
      );
    await db.query(
      "UPDATE forgia_interview SET state='publishing',execution_id=$2,expires_at=now()+interval '3 minutes',revision=revision+1,updated_at=now() WHERE id=$1",
      [id, execution],
    );
    await projectAudit(
      db,
      actor,
      "project.interview.publication.started",
      projectId,
      { interviewId: id },
    );
  }, database);
  let attempted = false;
  // Every step commits independently; the project lock still covers authorization and the remote send.
  const active = async (db: pg.PoolClient) => {
    // Serialize local permission/connection changes through the final authorization and single send.
    await lockProjects(db);
    const row = await readInterview(db, actor, projectId, id);
    if (
      row.state !== "publishing" ||
      row.executionId !== execution ||
      row.output?.reply.kind !== "proposal"
    )
      fail(409, "La pubblicazione non è più attiva.");
    if (!row.connectionId)
      fail(409, "Il collegamento ticketing è stato rimosso.");
    const sources = await repositoryMetadata(db, projectId);
    if (!row.sourceCheck)
      fail(409, "Verifica le copie dei repository prima di continuare.");
    assertSources(
      sources,
      row.sourceCheck,
      "I repository sono cambiati dopo l’analisi. Avvia una nuova intervista.",
    );
    const context = await ticketContext(db, actor, projectId, row.connectionId);
    if (
      context.connectionRevision !== row.connectionRevision ||
      context.revision !== row.systemRevision
    )
      fail(
        409,
        "Il collegamento ticketing è cambiato. Avvia una nuova intervista.",
      );
    const provider = ticketingProvider(context.provider);
    return { row, context, provider };
  };
  const checkpoint = async (db: pg.PoolClient, tickets: Ticket[]) => {
    const res = await db.query(
      `UPDATE forgia_interview SET published_ticket=$3,output=(output - 'pendingPublication') || jsonb_build_object('publishedTickets',$4::jsonb,'publicationVersion',1),expires_at=now()+interval '3 minutes',revision=revision+1,updated_at=now() WHERE id=$1 AND execution_id=$2 AND state='publishing'`,
      [
        id,
        execution,
        tickets.length ? JSON.stringify(tickets[0]) : null,
        JSON.stringify(tickets),
      ],
    );
    if (res.rowCount !== 1) fail(409, "La pubblicazione non è più attiva.");
  };
  try {
    if (pending !== undefined) {
      currentStep = "reconcile-checkpoint";
      const reconciliationStep = await transaction(async (db) => {
        const { row, context, provider } = await active(db);
        if (pending !== created.length)
          fail(409, "Checkpoint di pubblicazione non valido.");
        const proposal = row.output!.reply;
        if (proposal.kind !== "proposal")
          fail(409, "La proposta non è pronta per la pubblicazione.");
        const items = [proposal, ...(proposal.additionalTickets ?? [])];
        return { row, context, provider, items };
      }, database);
      if (reconciliation && "ticketId" in reconciliation) {
        // Perform remote provider lookup outside the global advisory lock.
        const ticket = await reconciliationStep.provider.detail(
          reconciliationStep.context,
          reconciliation.ticketId,
        );
        if (
          ticket.subject !== reconciliationStep.items[pending!]?.title ||
          created.some((item) => item.id === ticket.id) ||
          (pending > 0 &&
            ticket.parentId !== undefined &&
            ticket.parentId !== created[0]?.id) ||
          (pending === 0 &&
            reconciliationStep.row.originalTicket &&
            reconciliationStep.row.originalTicket.id !== ticket.id)
        )
          fail(
            409,
            "Il ticket indicato non corrisponde all’operazione da recuperare.",
          );
        created = await transaction(async (db) => {
          await active(db);
          await authorize(db, actor, projectId);
          const recovered = [...created, ticket];
          await checkpoint(db, recovered);
          return recovered;
        }, database);
      } else {
        created = await transaction(async (db) => {
          await active(db);
          await checkpoint(db, created);
          return created;
        }, database);
      }
      pending = undefined;
    }
    while (true) {
      // A committed marker makes a crash after the send distinguishable from a safe retry.
      let publishedCompanyId: string | undefined;
      const next = await transaction(async (db) => {
        const { row, context, provider } = await active(db);
        const proposal = row.output!.reply;
        if (proposal.kind !== "proposal")
          fail(409, "La proposta non è pronta per la pubblicazione.");
        const count = provider.supportsHierarchy
          ? 1 + (proposal.additionalTickets?.length ?? 0)
          : 1;
        if (created.length >= count) {
          publishedCompanyId = await currentOrganizationId(db);
          await db.query(
            "UPDATE forgia_interview SET state='published',execution_id=NULL,expires_at=NULL,revision=revision+1,updated_at=now() WHERE id=$1",
            [id],
          );
          await db.query(
            "DELETE FROM forgia_interview_attachment WHERE interview_id=$1",
            [id],
          );
          await projectAudit(
            db,
            actor,
            "project.interview.published",
            projectId,
            { interviewId: id },
          );
          return null;
        }
        await db.query(
          "UPDATE forgia_interview SET output=output || jsonb_build_object('pendingPublication',$2::int,'publicationVersion',1),expires_at=now()+interval '3 minutes',updated_at=now() WHERE id=$1",
          [id, created.length],
        );
        return { row, context, provider, proposal };
      }, database);
      if (!next) {
        if (publishedCompanyId) {
          await deleteEncryptedInterviewDir(publishedCompanyId, id);
        }
        break;
      }
      // Run remote detail/verify/write outside the global advisory lock so other
      // organizations and projects are not blocked by external ticketing latency.
      let expectedVersion: number | undefined;
      if (next.row.originalTicket && !created.length) {
        const actual = await next.provider.detail(
          next.context,
          next.row.originalTicket.id,
        );
        expectedVersion = actual.lockVersion;
        if (
          actual.updatedAt !== next.row.originalTicket.updatedAt ||
          actual.revisionTag !== next.row.originalTicket.revisionTag ||
          actual.subject !== next.row.originalTicket.subject ||
          (actual.description || "") !==
            (next.row.originalTicket.description || "")
        )
          fail(
            409,
            "Il ticket è stato modificato nel sistema esterno. Avvia una nuova intervista sul contenuto aggiornato.",
          );
      } else await next.provider.verify(next.context);
      await transaction(async (db) => {
        const refreshed = await active(db);
        if (
          refreshed.context.connectionRevision !==
            next.context.connectionRevision ||
          refreshed.context.revision !== next.context.revision
        )
          fail(
            409,
            "Il collegamento ticketing è cambiato. Avvia una nuova intervista.",
          );
        await authorize(db, actor, projectId);
        await db.query(
          "UPDATE forgia_interview SET expires_at=now()+interval '3 minutes',updated_at=now() WHERE id=$1 AND execution_id=$2 AND state='publishing'",
          [id, execution],
        );
      }, database);
      const items = [next.proposal, ...(next.proposal.additionalTickets ?? [])];
      const index = created.length;
      const item = items[index]!;
      currentStep = index === 0 ? "write-primary-ticket" : "write-child-ticket";
      currentAttempt = index + 1;
      attempted = true;
      publicationProvider = next.provider.id;
      const ticket = await next.provider.write(next.context, {
        id: index === 0 ? next.row.originalTicket?.id : undefined,
        expectedVersion,
        title: item.title,
        description:
          !next.provider.supportsHierarchy &&
          next.proposal.additionalTickets?.length
            ? formatConsolidatedDescription(next.proposal)
            : formatProposalDescription(item),
        ...(next.provider.supportsHierarchy && items.length > 1
          ? index === 0
            ? { hierarchyRole: "parent" as const }
            : {
                hierarchyRole: "child" as const,
                parentId: created[0]!.id,
                parentUrl: created[0]!.url,
              }
          : {}),
      });
      created = await transaction(async (db) => {
        await lockProjects(db);
        const completed = [...created, ticket];
        await checkpoint(db, completed);
        return completed;
      }, database);
      attempted = false;
    }
  } catch (error) {
    const uncertain =
      wasUncertain ||
      (attempted && !(error instanceof TicketWriteFailure && error.rejected));
    await transaction(async (db) => {
      const updated = await db.query(
        `UPDATE forgia_interview SET state=$3,output=CASE WHEN $4::boolean THEN output ELSE output - 'pendingPublication' END,execution_id=NULL,expires_at=NULL,revision=revision+1,updated_at=now() WHERE id=$1 AND execution_id=$2 AND state='publishing'`,
        [id, execution, uncertain ? "uncertain" : "proposal", uncertain],
      );
      if (updated.rowCount)
        await projectAudit(
          db,
          actor,
          "project.interview.publication.failed",
          projectId,
          { interviewId: id },
        );
    }, database);
    if (uncertain || error instanceof TicketWriteFailure) {
      const reason =
        error instanceof TicketWriteFailure
          ? error.reason
          : failureCategory(error);
      const outcome = uncertain ? "uncertain" : "rejected";
      recordDiagnostic({
        source: "interview",
        kind: "handled",
        referenceId: id,
        correlationId: id,
        event: "interview-publication-failed",
        category: reason,
        summary: `Pubblicazione ticket su ${publicationProvider} (${outcome}): ${reason}${error instanceof TicketWriteFailure && error.status ? ` (HTTP ${error.status})` : ""}`,
        operation: {
          area: "interview",
          name: "interview.publish",
          step: currentStep,
          targetType: "interview",
          targetId: id,
          durationMs: Date.now() - started,
          ...(currentAttempt ? { attempt: currentAttempt } : {}),
        },
        external: {
          service: "ticketing",
          provider: publicationProvider,
          operation: currentStep,
          outcome,
          ...(error instanceof TicketWriteFailure
            ? {
                rejected: error.rejected,
                ...(error.status ? { status: error.status } : {}),
                ...(error.endpoint ? { endpoint: error.endpoint } : {}),
              }
            : {}),
        },
        input: {
          fields: {
            interviewId: id,
            projectId,
            retry,
            confirmed: true,
          },
          omitted: [
            { field: "ticketDescription", reason: "free-text-omitted" },
            { field: "credentials", reason: "sensitive-credential" },
          ],
        },
        error,
        details: {
          outcome,
          provider: publicationProvider,
          reason,
        },
      });
    }
    if (uncertain)
      fail(
        409,
        "Esito della pubblicazione incerto. Controlla il ticketing esterno prima di riprovare per evitare duplicati.",
      );
    if (error instanceof TicketWriteFailure)
      fail(
        422,
        "Il ticketing ha rifiutato la pubblicazione. Controlla permessi di scrittura e campi obbligatori.",
      );
    throw error;
  }
  const result = await getInterview(actor, projectId, id);
  if (result.mode === "new" && result.state === "published") {
    await transaction(async (db) => {
      await lockProjects(db);
      const row = await readInterview(db, actor, projectId, id);
      if (row.state === "published")
        await db.query("DELETE FROM forgia_interview WHERE id=$1", [id]);
    }, database);
  }
  await releaseRuntimeSession(id);
  return result;
}
