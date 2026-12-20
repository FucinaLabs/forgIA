import type { ActivityPage } from "../../../shared/schemas/pagination";
import type pg from "pg";
import { runtimeProgress } from "./preview";
import { transaction } from "../../lib/database";
import { fail } from "../../lib/security";
import {
  readProject,
  assertProjectCapability,
  assertProjectEditable,
  lockProjects,
} from "../projects/policy";
import { systemContext, assertSystemCurrent } from "../ticketing/systems";
import type {
  InterviewAttachment,
  SavedInterview,
  InterviewSummary,
} from "../../../shared/schemas/saved-interviews";

export async function authorize(
  db: pg.PoolClient,
  actor: string,
  projectId: string,
) {
  const project = await readProject(db, actor, projectId);
  assertProjectEditable(project);
  // Fixed roles: only people who can manage this project may start AI or publish.
  assertProjectCapability(project, "project.update");
  return project;
}
export async function ticketContext(
  db: pg.PoolClient,
  actor: string,
  projectId: string,
  connectionId: string,
) {
  const row = (
    await db.query<{
      systemId: string;
      externalProject: string;
      issueTypeId: string | null;
      connectionRevision: number;
    }>(
      `SELECT system_id::text AS "systemId",external_project AS "externalProject",issue_type_id AS "issueTypeId",revision AS "connectionRevision" FROM forgia_ticketing_connection WHERE id=$1 AND project_id=$2`,
      [connectionId, projectId],
    )
  ).rows[0];
  if (!row) fail(404, "Collegamento ticketing non trovato.");
  return { ...(await systemContext(db, actor, row.systemId)), ...row };
}
export async function currentTicketContext(
  db: pg.PoolClient,
  actor: string,
  projectId: string,
  connectionId: string,
  current: Awaited<ReturnType<typeof ticketContext>>,
) {
  const actual = await ticketContext(db, actor, projectId, connectionId);
  await assertSystemCurrent(db, actor, current);
  if (
    actual.connectionRevision !== current.connectionRevision ||
    actual.systemId !== current.systemId
  )
    fail(409, "Il collegamento ticketing è cambiato. Aggiorna i dati.");
}
export type StoredInterview = SavedInterview & {
  exclusionPolicy: import("../../../shared/schemas/ai-exclusions").InterviewExclusionPolicy;
  connectionRevision: number;
  systemRevision: number;
  checkedAt: Date | null;
  executionId: string | null;
  sessionEpoch: number;
  expiresAt: Date | null;
};
const select = `SELECT id,connection_id::text AS "connectionId",connection_revision AS "connectionRevision",system_revision AS "systemRevision",mode,topic,provider,model,state,revision,draft_answer AS "draftAnswer",usage,history,output,source_check AS "sourceCheck",checked_at AS "checkedAt",execution_id AS "executionId",runtime_session_epoch AS "sessionEpoch",ai_exclusion_policy AS "exclusionPolicy",expires_at AS "expiresAt",original_ticket AS "originalTicket",published_ticket AS "publishedTicket",use_project_knowledge AS "useProjectKnowledge",use_organization_knowledge AS "useOrganizationKnowledge",updated_at AS "updatedAt" FROM forgia_interview`;
export async function readInterview(
  db: pg.PoolClient,
  actor: string,
  projectId: string,
  id: string,
) {
  await authorize(db, actor, projectId);
  const row = (
    await db.query<StoredInterview>(
      `${select} WHERE id=$1 AND project_id=$2 AND owner_id=$3 FOR UPDATE`,
      [id, projectId, actor],
    )
  ).rows[0];
  if (!row) fail(404, "Intervista non trovata.");
  // A crashed process cannot keep a conversation busy indefinitely. Publishing is never replayed.
  if (
    (row.state === "running" || row.state === "publishing") &&
    row.expiresAt &&
    row.expiresAt.getTime() < Date.now()
  ) {
    row.state =
      row.state === "publishing"
        ? "uncertain"
        : row.output?.reply.kind === "proposal"
          ? "proposal"
          : row.output?.reply.kind === "question"
            ? "question"
            : "ready";
    row.revision++;
    await db.query(
      "UPDATE forgia_interview SET state=$2,revision=$3,execution_id=NULL,expires_at=NULL,updated_at=now() WHERE id=$1",
      [id, row.state, row.revision],
    );
  }
  return row;
}
export function assertUnpublishedContext(row: StoredInterview) {
  if (row.output?.publishedTickets?.length)
    fail(
      409,
      "La pubblicazione è già iniziata: puoi modificare solo i ticket ancora da pubblicare.",
    );
}
export function assertVersion(row: StoredInterview, version: number) {
  if (row.revision !== version)
    fail(409, "L’intervista è cambiata. Ricarica prima di continuare.");
}
function dto(row: StoredInterview): SavedInterview {
  return {
    exclusions: {
      capturedAt: row.exclusionPolicy.capturedAt,
      ruleCount: row.exclusionPolicy.repositories.reduce(
        (total, repo) => total + repo.rules.length,
        0,
      ),
    },
    id: row.id,
    connectionId: row.connectionId,
    mode: row.mode,
    topic: row.topic,
    provider: row.provider,
    model: row.model,
    state: row.state,
    revision: row.revision,
    draftAnswer: row.draftAnswer,
    usage: row.usage,
    history: row.history,
    output: row.output,
    sourceCheck: row.sourceCheck,
    originalTicket: row.originalTicket,
    publishedTicket: row.publishedTicket,
    useProjectKnowledge: row.useProjectKnowledge,
    useOrganizationKnowledge: row.useOrganizationKnowledge,
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}
export async function listInterviewAttachments(
  db: pg.PoolClient,
  interviewId: string,
): Promise<InterviewAttachment[]> {
  const rows = (
    await db.query<{
      id: string;
      kind: "image" | "text" | "link";
      name: string;
      mimeType: string;
      sizeBytes: number;
      url: string | null;
      createdAt: Date;
    }>(
      `SELECT id::text,kind,name,mime_type AS "mimeType",size_bytes AS "sizeBytes",url,created_at AS "createdAt"
       FROM forgia_interview_attachment WHERE interview_id=$1 ORDER BY created_at ASC`,
      [interviewId],
    )
  ).rows;
  return rows.map((row) => ({
    ...row,
    createdAt: new Date(row.createdAt).toISOString(),
  }));
}
export async function getInterview(
  actor: string,
  projectId: string,
  id: string,
) {
  const { row, attachments } = await transaction(async (db) => {
    await lockProjects(db);
    const row = await readInterview(db, actor, projectId, id);
    return {
      row,
      attachments: await listInterviewAttachments(db, id),
    };
  });
  return {
    ...dto(row),
    attachments,
    ...(row.state === "running" && row.executionId
      ? await runtimeProgress(row.executionId)
      : {}),
  };
}
export async function listInterviews(
  actor: string,
  projectId: string,
  connectionId?: string,
  {
    page = 1,
    pageSize = 50,
    states,
  }: ActivityPage<InterviewSummary["state"]> = {},
) {
  return transaction(async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await authorize(db, actor, projectId);
    const scope = `FROM forgia_interview WHERE project_id=$1 AND owner_id=$2 AND ($3::uuid IS NULL OR connection_id=$3)`;
    const matches = "($4::text[] IS NULL OR state=ANY($4))";
    const params = [
      projectId,
      actor,
      connectionId || null,
      states?.length ? states : null,
    ];
    const counts = await db.query<{
      total: number;
      scopeTotal: number;
      active: boolean;
    }>(
      `SELECT count(*)::int AS "scopeTotal",count(*) FILTER(WHERE ${matches})::int AS total,
    count(*) FILTER(WHERE state IN ('running','publishing'))>0 AS active ${scope}`,
      params,
    );
    const rows = (
      await db.query<InterviewSummary>(
        `SELECT id,connection_id::text AS "connectionId",coalesce(original_ticket->>'subject',topic) AS title,mode,state,updated_at AS "updatedAt"
         ${scope} AND ${matches} ORDER BY updated_at DESC,id DESC LIMIT $5 OFFSET $6`,
        [...params, pageSize, (page - 1) * pageSize],
      )
    ).rows;
    return {
      ...counts.rows[0]!,
      items: rows.map((row) => ({
        ...row,
        updatedAt: new Date(row.updatedAt).toISOString(),
      })),
    };
  });
}
