import { setActiveDiagnosticOperation } from "../audit/diagnostics";
import { aiProviderSchema } from "../../../shared/schemas/ai";
import {
  defaultAi,
  interviewAi,
  acquireAi,
  assertAiCurrent,
  releaseAi,
} from "../ai/service";
import { randomUUID } from "node:crypto";
import { getConfig } from "../../lib/config";
import { captureExclusionPolicy } from "../repositories/exclusions";
import {
  currentOrganizationId,
  getDatabase,
  transaction,
} from "../../lib/database";
import { fail } from "../../lib/security";
import {
  lockProjects,
  projectAudit,
  assertProjectRevision,
} from "../projects/policy";
import { ticketingProvider } from "../ticketing/registry";
import {
  executeInterview,
  openRuntimeStream,
  releaseRuntimeSession,
} from "./preview";
import {
  authorize,
  ticketContext,
  currentTicketContext,
  readInterview,
  assertVersion,
  assertUnpublishedContext,
  getInterview,
} from "./store";
import {
  repositoryMetadata,
  checkRepositories,
  assertSources,
  repositoryRefs,
} from "./repositories";
import { readTurnAttachmentRows, resolveTurnAttachments } from "./attachments";
import { deleteEncryptedInterviewDir } from "./attachment-storage";
import { listEnabledProjectKnowledge } from "../projects/knowledge";
import { listEnabledOrganizationKnowledge } from "../organizations/knowledge";
import type {
  InterviewCreate,
  InterviewCommand,
} from "../../../shared/schemas/saved-interviews";
import type { Ticket } from "../../../shared/schemas/ticketing";
import { interviewUsageSchema } from "../../../shared/schemas/interviews";

function buildExistingTopic(original: Ticket) {
  const base = {
    title: original.subject,
    description: original.description || "",
  };
  let serialized = JSON.stringify(base);
  if (serialized.length > 12000)
    fail(413, "Il ticket supera il limite dell’intervista.");
  if (!original.comments?.length) return serialized;
  const kept: NonNullable<Ticket["comments"]> = [];
  for (let index = original.comments.length - 1; index >= 0; index--) {
    const candidate = [original.comments[index]!, ...kept];
    const next = JSON.stringify({ ...base, comments: candidate });
    if (next.length > 12000) break;
    kept.unshift(original.comments[index]!);
    serialized = next;
  }
  return serialized;
}

export async function createInterview(
  actor: string,
  projectId: string,
  input: InterviewCreate,
) {
  const database = getDatabase();
  const context = await transaction(async (db) => {
    const project = await authorize(db, actor, projectId);
    await repositoryMetadata(db, projectId);
    let ai: { provider: string; model: string; revision: number };
    if (input.ai) {
      await interviewAi(db, actor, input.ai);
      ai = input.ai;
    } else ai = await defaultAi(db, actor);
    return {
      project,
      ai,
      ticket: await ticketContext(db, actor, projectId, input.connectionId),
    };
  }, database);
  const original = input.ticketId
    ? await ticketingProvider(context.ticket.provider).detail(
        context.ticket,
        input.ticketId,
        { includeComments: true },
      )
    : null;
  const topic = original ? buildExistingTopic(original) : input.topic;
  if (topic.length > 12000)
    fail(413, "Il ticket supera il limite dell’intervista.");
  const id = randomUUID();
  await transaction(async (db) => {
    await lockProjects(db);
    const project = await authorize(db, actor, projectId);
    assertProjectRevision(project.revision, context.project.revision);
    await repositoryMetadata(db, projectId);
    await currentTicketContext(
      db,
      actor,
      projectId,
      input.connectionId,
      context.ticket,
    );
    let ai: { provider: string; model: string; revision: number };
    if (input.ai) {
      await interviewAi(db, actor, input.ai);
      ai = input.ai;
    } else {
      ai = await defaultAi(db, actor);
      if (
        ai.provider !== context.ai.provider ||
        ai.model !== context.ai.model ||
        ai.revision !== context.ai.revision
      )
        fail(409, "Il collegamento AI è cambiato. Aggiorna i dati.");
    }
    await db.query(
      `INSERT INTO forgia_interview(id,project_id,owner_id,connection_id,connection_revision,system_revision,mode,topic,original_ticket,provider,model,use_project_knowledge,use_organization_knowledge,ai_exclusion_policy) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        id,
        projectId,
        actor,
        input.connectionId,
        context.ticket.connectionRevision,
        context.ticket.revision,
        original ? "existing" : "new",
        topic,
        original,
        ai.provider,
        ai.model,
        input.useProjectKnowledge,
        input.useOrganizationKnowledge,
        JSON.stringify(await captureExclusionPolicy(db, projectId)),
      ],
    );
    await projectAudit(db, actor, "project.interview.created", projectId, {
      interviewId: id,
    });
  }, database);
  return getInterview(actor, projectId, id);
}
export async function manageInterview(
  actor: string,
  projectId: string,
  id: string,
  input: Extract<InterviewCommand, { action: "model" | "delete" }>,
) {
  let deletedCompanyId: string | undefined;
  await transaction(async (db) => {
    await lockProjects(db);
    const row = await readInterview(db, actor, projectId, id);
    assertVersion(row, input.revision);
    if (["running", "publishing"].includes(row.state))
      fail(409, "Attendi il completamento dell’attività in corso.");
    if (input.action === "delete") {
      deletedCompanyId = await currentOrganizationId(db);
      await db.query("DELETE FROM forgia_interview WHERE id=$1", [id]);
      await projectAudit(db, actor, "project.interview.deleted", projectId, {
        interviewId: id,
      });
    } else {
      assertUnpublishedContext(row);
      if (!["ready", "question", "proposal"].includes(row.state))
        fail(409, "Questo stato non consente di cambiare modello.");
      await interviewAi(db, actor, input.ai);
      await db.query(
        "UPDATE forgia_interview SET provider=$2,model=$3,revision=revision+1,updated_at=now() WHERE id=$1",
        [id, input.ai.provider, input.ai.model],
      );
    }
  });
  if (input.action === "delete") {
    if (deletedCompanyId) {
      await deleteEncryptedInterviewDir(deletedCompanyId, id);
    }
    await releaseRuntimeSession(id);
  }
  return input.action === "delete"
    ? { deleted: true }
    : getInterview(actor, projectId, id);
}
export async function checkInterview(
  actor: string,
  projectId: string,
  id: string,
  revision: number,
) {
  const database = getDatabase();
  const metadata = await transaction(async (db) => {
    const row = await readInterview(db, actor, projectId, id);
    assertVersion(row, revision);
    if (!["ready", "question", "proposal"].includes(row.state))
      fail(409, "Questo stato non consente un nuovo turno.");
    return repositoryMetadata(db, projectId);
  }, database);
  const sources = await checkRepositories(actor, projectId, metadata);
  await transaction(async (db) => {
    await lockProjects(db);
    const row = await readInterview(db, actor, projectId, id);
    assertVersion(row, revision);
    assertSources(await repositoryMetadata(db, projectId), sources);
    await db.query(
      "UPDATE forgia_interview SET source_check=$2,checked_at=now(),revision=revision+1,updated_at=now() WHERE id=$1",
      [id, JSON.stringify(sources)],
    );
  }, database);
  return getInterview(actor, projectId, id);
}
export async function editInterviewAnswer(
  actor: string,
  projectId: string,
  id: string,
  input: Extract<InterviewCommand, { action: "editAnswer" }>,
) {
  await transaction(async (db) => {
    await lockProjects(db);
    const row = await readInterview(db, actor, projectId, id);
    assertVersion(row, input.revision);
    assertUnpublishedContext(row);
    if (!["question", "proposal"].includes(row.state) || !row.output)
      fail(409, "Questo stato non consente di modificare la risposta.");
    const entry = row.history[input.index];
    if (!entry || entry.kind === "note") fail(404, "Risposta non trovata.");
    const history = row.history.map((item, index) =>
      index === input.index ? { ...item, answer: input.answer } : item,
    );
    await db.query(
      "UPDATE forgia_interview SET history=$2,output=$3,checked_at=NULL,runtime_session_epoch=runtime_session_epoch+1,revision=revision+1,updated_at=now() WHERE id=$1",
      [
        id,
        JSON.stringify(history),
        JSON.stringify({ ...row.output, contextDirty: true }),
      ],
    );
    await projectAudit(
      db,
      actor,
      "project.interview.answer.updated",
      projectId,
      { interviewId: id },
    );
  });
  return getInterview(actor, projectId, id);
}
export async function turnInterview(
  actor: string,
  projectId: string,
  id: string,
  input: Extract<InterviewCommand, { action: "turn" | "propose" }>,
) {
  const database = getDatabase(),
    execution = randomUUID();
  const isPropose = input.action === "propose";
  const contextOnly = isPropose ? false : input.contextOnly;
  const submittedAnswer = isPropose ? "" : input.answer;
  const requestedAi = isPropose ? undefined : input.ai;
  setActiveDiagnosticOperation({
    area: "interview",
    name: isPropose ? "interview.propose" : "interview.turn",
    step: "prepare",
    targetType: "interview",
    targetId: id,
  });
  const context = await transaction(async (db) => {
    await lockProjects(db);
    const row = await readInterview(db, actor, projectId, id);
    assertVersion(row, input.revision);
    assertUnpublishedContext(row);
    if (
      !["ready", "question"].includes(row.state) &&
      !(row.state === "proposal" && (contextOnly || isPropose))
    )
      fail(409, "Questo stato non consente un nuovo turno.");
    if (row.output?.contextDirty && !contextOnly && !isPropose)
      fail(409, "Aggiorna l’analisi dopo aver modificato il contesto.");
    if (
      row.output?.pendingContext &&
      row.draftAnswer &&
      !contextOnly &&
      !isPropose
    )
      fail(409, "Invia le informazioni aggiuntive rimaste in sospeso.");
    const attachmentRows = await readTurnAttachmentRows(db, id);
    if (
      contextOnly &&
      !submittedAnswer &&
      !row.output?.contextDirty &&
      !attachmentRows.length
    )
      fail(400, "Inserisci informazioni aggiuntive.");
    if (requestedAi) {
      if (row.state !== "ready" || row.history.length || row.output)
        fail(
          409,
          "Il modello può essere cambiato solo prima dell’avvio dell’intervista.",
        );
      await interviewAi(db, actor, requestedAi);
      await db.query(
        "UPDATE forgia_interview SET provider=$2,model=$3 WHERE id=$1",
        [id, requestedAi.provider, requestedAi.model],
      );
      row.provider = requestedAi.provider;
      row.model = requestedAi.model;
    }
    if (!aiProviderSchema.safeParse(row.provider).success)
      fail(
        409,
        "Questa intervista usa un collegamento precedente. Avvia una nuova intervista con il tuo account AI.",
      );
    if (
      !row.sourceCheck ||
      !row.checkedAt ||
      Date.now() - row.checkedAt.getTime() > 120000
    )
      fail(409, "Verifica le copie dei repository prima di continuare.");
    if (
      row.sourceCheck.some((source) => source.freshness !== "current") &&
      !input.acceptAvailableCopy
    )
      fail(409, "Conferma se vuoi continuare con le copie disponibili.");
    assertSources(await repositoryMetadata(db, projectId), row.sourceCheck);
    if (!row.connectionId)
      fail(409, "Il collegamento ticketing è stato rimosso.");
    const ticket = await ticketContext(db, actor, projectId, row.connectionId);
    if (
      ticket.connectionRevision !== row.connectionRevision ||
      ticket.revision !== row.systemRevision
    )
      fail(
        409,
        "Il collegamento ticketing è cambiato. Avvia una nuova intervista.",
      );
    const seenAttachments = new Set(
      row.history.flatMap((entry) =>
        (entry.attachments ?? []).map((item) => item.id),
      ),
    );
    const turnAttachments = attachmentRows
      .filter((item) => !seenAttachments.has(item.id))
      .map(({ id: attId, kind, name, url }) => ({
        id: attId,
        kind,
        name,
        url,
      }));
    const history = [...row.history];
    const submittedAt = new Date().toISOString();
    const priorDraft =
      contextOnly && row.output?.reply.kind === "question"
        ? (row.output.pendingContext
            ? row.output.priorDraft
            : row.draftAnswer) || ""
        : "";
    if (priorDraft && row.output?.reply.kind === "question") {
      history.push({
        question: row.output.reply.question,
        answer: priorDraft,
        questionAt: row.output.questionAt,
        answerAt: row.output.pendingContext
          ? row.output.priorDraftAt
          : row.output.pendingAnswerAt,
        skillVersion: row.output.skillVersion,
        consulted: row.output.consulted,
      });
    }
    if (contextOnly && (submittedAnswer || turnAttachments.length)) {
      if (!row.output) fail(409, "L’intervista non è ancora avviata.");
      history.push({
        kind: "note",
        question: "Informazioni aggiuntive fornite dall’utente",
        answer: submittedAnswer || "Allegati aggiuntivi",
        answerAt: submittedAt,
        ...(turnAttachments.length ? { attachments: turnAttachments } : {}),
        skillVersion: row.output.skillVersion,
        consulted: row.output.consulted,
      });
    } else if (
      !isPropose &&
      !contextOnly &&
      row.output?.reply.kind === "question"
    ) {
      if (!submittedAnswer) fail(400, "Inserisci la risposta alla domanda.");
      history.push({
        question: row.output.reply.question,
        answer: submittedAnswer,
        questionAt: row.output.questionAt,
        answerAt: submittedAt,
        ...(turnAttachments.length ? { attachments: turnAttachments } : {}),
        skillVersion: row.output.skillVersion,
        consulted: row.output.consulted,
      });
    } else if (
      (row.state === "ready" || isPropose) &&
      !contextOnly &&
      !submittedAnswer &&
      turnAttachments.length
    ) {
      history.push({
        kind: "note",
        question: isPropose ? "Allegati per la proposta" : "Allegati iniziali",
        answer: isPropose ? "Allegati per la proposta" : "Allegati iniziali",
        answerAt: submittedAt,
        attachments: turnAttachments,
        skillVersion: row.output?.skillVersion ?? "",
        consulted: row.output?.consulted ?? [],
      });
    } else if (!isPropose && !contextOnly && submittedAnswer)
      fail(400, "Non è presente una domanda a cui rispondere.");
    if (row.mode === "existing" && row.originalTicket?.id) {
      const sameTicketRunning = await db.query(
        `SELECT 1 FROM forgia_interview WHERE project_id=$1 AND owner_id=$2 AND id<>$3 AND mode='existing' AND original_ticket->>'id'=$4 AND state='running' AND (expires_at IS NULL OR expires_at>now()) LIMIT 1`,
        [projectId, actor, id, row.originalTicket.id],
      );
      if (sameTicketRunning.rowCount)
        fail(
          409,
          "È già in corso un’altra intervista su questo ticket. Attendi il completamento prima di continuare.",
        );
    }
    if (history.length > 100)
      fail(409, "L’intervista ha raggiunto il limite di turni.");
    const expiresSeconds = Math.ceil((getConfig().piTimeoutMs + 60000) / 1000);
    await db.query(
      "UPDATE forgia_interview SET state='running',execution_id=$2,draft_answer=$3,output=$4,expires_at=now()+($5*interval '1 second'),revision=revision+1,updated_at=now() WHERE id=$1",
      [
        id,
        execution,
        submittedAnswer,
        row.output
          ? JSON.stringify({
              ...row.output,
              pendingContext: contextOnly,
              pendingAnswerAt: submittedAt,
              ...(priorDraft ? { priorDraft } : {}),
              ...(priorDraft
                ? {
                    priorDraftAt: row.output.pendingContext
                      ? row.output.priorDraftAt
                      : row.output.pendingAnswerAt,
                  }
                : {}),
            })
          : null,
        expiresSeconds,
      ],
    );
    return {
      row,
      ticket,
      history,
      project: await authorize(db, actor, projectId),
      repositories: await repositoryRefs(db, projectId, row.exclusionPolicy),
      attachmentRows,
      organizationKnowledge: row.useOrganizationKnowledge
        ? await listEnabledOrganizationKnowledge(db)
        : [],
      projectKnowledge: row.useProjectKnowledge
        ? await listEnabledProjectKnowledge(db, projectId)
        : [],
    };
  }, database);
  let ai: Awaited<ReturnType<typeof acquireAi>> | undefined;
  try {
    setActiveDiagnosticOperation({ step: "acquire-ai" });
    ai = await acquireAi(actor, context.row.provider);
    if (requestedAi && ai.revision !== requestedAi.revision)
      fail(409, "Il collegamento AI è cambiato. Aggiorna i dati.");
    await transaction(async (db) => {
      await lockProjects(db);
      const current = await readInterview(db, actor, projectId, id);
      if (current.executionId !== execution || current.state !== "running")
        fail(409, "Il turno è scaduto. Ricarica l’intervista.");
      assertProjectRevision(
        (await authorize(db, actor, projectId)).revision,
        context.project.revision,
      );
      await currentTicketContext(
        db,
        actor,
        projectId,
        current.connectionId!,
        context.ticket,
      );
      assertSources(
        await repositoryMetadata(db, projectId),
        context.row.sourceCheck!,
      );
      await assertAiCurrent(
        db,
        actor,
        context.row.provider,
        ai!.lease,
        ai!.revision,
      );
    }, database);
    setActiveDiagnosticOperation({ step: "resolve-attachments" });
    const attachments = await resolveTurnAttachments(context.attachmentRows);
    setActiveDiagnosticOperation({ step: "execute-runtime" });
    const output = await executeInterview(
      {
        topic: context.row.topic,
        mode: context.row.mode,
        history: context.history.map(({ question, answer }) => ({
          question,
          answer,
        })),
        provider: context.row.provider,
        model: context.row.model,
        apiKey: ai.apiKey ?? "",
        ...(ai.baseUrl ? { baseUrl: ai.baseUrl } : {}),
        credential: ai.credential,
        sessionKey: id,
        sessionEpoch: context.row.sessionEpoch,
        ...(isPropose ? { forceProposal: true } : {}),
        jobId: execution,
        supportsHierarchy: ticketingProvider(context.ticket.provider)
          .supportsHierarchy,
        ...(attachments ? { attachments } : {}),
        ...(context.organizationKnowledge.length
          ? { organizationKnowledge: context.organizationKnowledge }
          : {}),
        ...(context.projectKnowledge.length
          ? { projectKnowledge: context.projectKnowledge }
          : {}),
      },
      context.repositories,
      { projectId },
    );
    setActiveDiagnosticOperation({ step: "commit-output" });
    await transaction(async (db) => {
      await lockProjects(db);
      await assertAiCurrent(
        db,
        actor,
        context.row.provider,
        ai!.lease,
        ai!.revision,
      );
      const row = await readInterview(db, actor, projectId, id);
      if (row.executionId !== execution || row.state !== "running")
        fail(409, "Il turno è scaduto. Ricarica l’intervista.");
      assertProjectRevision(
        (await authorize(db, actor, projectId)).revision,
        context.project.revision,
      );
      await currentTicketContext(
        db,
        actor,
        projectId,
        row.connectionId!,
        context.ticket,
      );
      assertSources(
        await repositoryMetadata(db, projectId),
        context.row.sourceCheck!,
      );
      const previousUsage = row.usage
        ? interviewUsageSchema.parse(row.usage)
        : null;
      const currentUsage = output.usage;
      const usage = currentUsage
        ? interviewUsageSchema.parse({
            input: (previousUsage?.input ?? 0) + currentUsage.input,
            output: (previousUsage?.output ?? 0) + currentUsage.output,
            cacheRead: (previousUsage?.cacheRead ?? 0) + currentUsage.cacheRead,
            cacheWrite:
              (previousUsage?.cacheWrite ?? 0) + currentUsage.cacheWrite,
          })
        : previousUsage;
      await db.query(
        "UPDATE forgia_interview SET state=$2,history=$3,output=$4,usage=$5,draft_answer='',execution_id=NULL,expires_at=NULL,checked_at=NULL,revision=revision+1,updated_at=now() WHERE id=$1",
        [
          id,
          output.reply.kind,
          JSON.stringify(context.history),
          JSON.stringify({
            ...output,
            ...(output.reply.kind === "question"
              ? { questionAt: new Date().toISOString() }
              : {}),
          }),
          usage ? JSON.stringify(usage) : null,
        ],
      );
      await projectAudit(db, actor, "project.interview.turn", projectId, {
        interviewId: id,
      });
    }, database);
  } catch (error) {
    // Release only this generation. Keep the question and submitted answer available for an explicit retry.
    await database
      .query(
        "UPDATE forgia_interview SET state=$3,execution_id=NULL,expires_at=NULL,checked_at=NULL,revision=revision+1,updated_at=now() WHERE id=$1 AND execution_id=$2 AND state='running'",
        [id, execution, context.row.state],
      )
      .catch(() => undefined);
    throw error;
  } finally {
    if (ai)
      await releaseAi(actor, context.row.provider, ai.lease).catch(
        () => undefined,
      );
  }
  return getInterview(actor, projectId, id);
}
export async function saveProposal(
  actor: string,
  projectId: string,
  id: string,
  input: Extract<InterviewCommand, { action: "proposal" }>,
) {
  await transaction(async (db) => {
    await lockProjects(db);
    const row = await readInterview(db, actor, projectId, id);
    assertVersion(row, input.revision);
    if (
      row.state !== "proposal" ||
      row.output?.reply.kind !== "proposal" ||
      row.output.contextDirty ||
      (row.output.pendingContext && !!row.draftAnswer)
    )
      fail(409, "La proposta non è modificabile in questo stato.");
    const previousItems = [
      row.output.reply,
      ...(row.output.reply.additionalTickets ?? []),
    ];
    const nextItems = [
      input.proposal,
      ...(input.proposal.additionalTickets ?? []),
    ];
    const canonical = (item: (typeof nextItems)[number]) =>
      JSON.stringify({
        title: item.title,
        description: item.description,
        criteria: item.criteria,
        openQuestions: item.openQuestions ?? [],
      });
    if (row.output.publishedTickets?.length && row.connectionId) {
      const context = await ticketContext(
        db,
        actor,
        projectId,
        row.connectionId,
      );
      if (
        !ticketingProvider(context.provider).supportsHierarchy &&
        JSON.stringify(previousItems.map(canonical)) !==
          JSON.stringify(nextItems.map(canonical))
      )
        fail(409, "Non puoi modificare o rimuovere ticket già pubblicati.");
    }
    for (
      let index = 0;
      index < (row.output.publishedTickets?.length ?? 0);
      index++
    ) {
      if (
        !nextItems[index] ||
        canonical(previousItems[index]!) !== canonical(nextItems[index]!)
      )
        fail(409, "Non puoi modificare o rimuovere ticket già pubblicati.");
    }
    await db.query(
      "UPDATE forgia_interview SET output=$2,revision=revision+1,updated_at=now() WHERE id=$1",
      [
        id,
        JSON.stringify({
          ...row.output,
          reply: { kind: "proposal", ...input.proposal },
        }),
      ],
    );
    await projectAudit(
      db,
      actor,
      "project.interview.proposal.saved",
      projectId,
      { interviewId: id },
    );
  });
  return getInterview(actor, projectId, id);
}

export async function openInterviewStream(
  actor: string,
  projectId: string,
  id: string,
  signal: AbortSignal,
) {
  const row = await transaction(async (db) => {
    const current = await readInterview(db, actor, projectId, id);
    return { state: current.state, executionId: current.executionId };
  });
  if (row.state !== "running" || !row.executionId) return null;
  return openRuntimeStream(row.executionId, signal);
}
