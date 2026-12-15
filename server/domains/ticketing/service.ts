import { setActiveDiagnosticOperation } from "../audit/diagnostics";
import { randomUUID } from "node:crypto";
import { getDatabase, transaction } from "../../lib/database";
import { fail } from "../../lib/security";
import {
  readProject,
  assertProjectEditable,
  assertProjectCapability,
  projectAudit,
  lockProjects,
} from "../projects/policy";
import { ticketingProvider } from "./registry";
import { jiraIssueTypes } from "./providers/jira";
import { systemContext, assertSystemCurrent } from "./systems";
import type {
  TicketingConnectionInput,
  TicketingConnection,
} from "../../../shared/schemas/ticketing";
export async function connections(actor: string, projectId: string) {
  return transaction(async (db) => {
    await readProject(db, actor, projectId);
    return {
      items: (
        await db.query<TicketingConnection>(
          `SELECT c.id::text,c.system_id::text AS "systemId",s.name,s.provider,s.url,c.external_project AS "externalProject",c.issue_type_id AS "issueTypeId",c.revision,EXISTS(SELECT 1 FROM forgia_ticketing_credential WHERE system_id=s.id AND person_id=$2) AS "hasCredential" FROM forgia_ticketing_connection c JOIN forgia_ticketing_system s ON s.id=c.system_id WHERE c.project_id=$1 ORDER BY s.name,c.id`,
          [projectId, actor],
        )
      ).rows,
    };
  });
}
export async function createConnection(
  actor: string,
  projectId: string,
  input: TicketingConnectionInput,
) {
  const database = getDatabase();
  const current = await transaction(async (db) => {
    const project = await readProject(db, actor, projectId);
    assertProjectEditable(project);
    assertProjectCapability(project, "project.ticketing.manage");
    return systemContext(db, actor, input.systemId);
  }, database);
  if (current.provider === "jira" && !input.issueTypeId)
    fail(400, "Scegli un tipo di issue Jira disponibile.");
  if (
    current.provider === "jira" &&
    !(
      await jiraIssueTypes({
        ...current,
        externalProject: input.externalProject,
      })
    ).some((type) => type.id === input.issueTypeId)
  )
    fail(400, "Scegli un tipo di issue Jira disponibile.");
  const external = await ticketingProvider(current.provider).verify({
    ...current,
    externalProject: input.externalProject,
    issueTypeId: input.issueTypeId,
  });
  return transaction(async (db) => {
    await lockProjects(db);
    const project = await readProject(db, actor, projectId);
    assertProjectEditable(project);
    assertProjectCapability(project, "project.ticketing.manage");
    await assertSystemCurrent(db, actor, current);
    if (
      (
        await db.query(
          "SELECT 1 FROM forgia_ticketing_connection WHERE project_id=$1 AND system_id=$2 AND external_project=$3",
          [projectId, input.systemId, external.projectId],
        )
      ).rowCount
    )
      fail(409, "Questo progetto esterno è già collegato.");
    const id = randomUUID();
    await db.query(
      "INSERT INTO forgia_ticketing_connection(id,project_id,system_id,external_project,issue_type_id) VALUES($1,$2,$3,$4,$5)",
      [
        id,
        projectId,
        input.systemId,
        external.projectId,
        current.provider === "jira" ? input.issueTypeId : null,
      ],
    );
    await projectAudit(db, actor, "ticketing.connected", projectId);
    return { id };
  }, database);
}
async function context(actor: string, projectId: string, id: string) {
  return transaction(async (db) => {
    const project = await readProject(db, actor, projectId);
    if (project.state === "trash")
      fail(409, "Ripristina il progetto prima di consultare i ticket.");
    const row = (
      await db.query<{
        systemId: string;
        externalProject: string;
        issueTypeId: string | null;
        connectionRevision: number;
      }>(
        `SELECT system_id::text AS "systemId",external_project AS "externalProject",issue_type_id AS "issueTypeId",revision AS "connectionRevision" FROM forgia_ticketing_connection WHERE id=$1 AND project_id=$2`,
        [id, projectId],
      )
    ).rows[0];
    if (!row) fail(404, "Collegamento ticketing non trovato.");
    return { ...(await systemContext(db, actor, row.systemId)), ...row };
  });
}
export async function remove(actor: string, projectId: string, id: string) {
  return transaction(async (db) => {
    await lockProjects(db);
    const project = await readProject(db, actor, projectId);
    assertProjectEditable(project);
    assertProjectCapability(project, "project.ticketing.manage");
    const result = await db.query(
      "DELETE FROM forgia_ticketing_connection WHERE id=$1 AND project_id=$2",
      [id, projectId],
    );
    if (!result.rowCount) fail(404, "Collegamento ticketing non trovato.");
    await projectAudit(db, actor, "ticketing.disconnected", projectId);
    return { ok: true };
  });
}
async function publish<T>(
  actor: string,
  projectId: string,
  id: string,
  operation: (current: Awaited<ReturnType<typeof context>>) => Promise<T>,
) {
  const database = getDatabase();
  const current = await context(actor, projectId, id);
  const result = await operation(current);
  await transaction(async (db) => {
    await lockProjects(db);
    const project = await readProject(db, actor, projectId);
    if (project.state === "trash")
      fail(409, "Ripristina il progetto prima di consultare i ticket.");
    await assertSystemCurrent(db, actor, current);
    const check = await db.query(
      "SELECT 1 FROM forgia_ticketing_connection WHERE id=$1 AND project_id=$2 AND system_id=$3 AND revision=$4",
      [id, projectId, current.systemId, current.connectionRevision],
    );
    if (!check.rowCount)
      fail(409, "Il collegamento ticketing è cambiato. Aggiorna i dati.");
  }, database);
  return result;
}
export function searchTickets(
  actor: string,
  projectId: string,
  id: string,
  input: { q: string; page: number; pageSize: number; statusId: string },
) {
  setActiveDiagnosticOperation({
    area: "ticketing",
    name: "ticketing.search",
    targetType: "ticketing_connection",
    targetId: id,
  });
  return publish(actor, projectId, id, (current) =>
    ticketingProvider(current.provider).search(current, input),
  );
}
export function ticketStatuses(actor: string, projectId: string, id: string) {
  setActiveDiagnosticOperation({
    area: "ticketing",
    name: "ticketing.statuses",
    targetType: "ticketing_connection",
    targetId: id,
  });
  return publish(actor, projectId, id, async (current) => ({
    items: await ticketingProvider(current.provider).statuses(current),
  }));
}
