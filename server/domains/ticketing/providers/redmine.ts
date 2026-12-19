import { z } from "zod";
import type {
  TicketingContext,
  TicketingSystemContext,
  TicketingProvider,
} from "../provider";
import { fail } from "../../../lib/security";
const reference = z.object({
  id: z.number().int().positive(),
  name: z.string(),
});
const issue = z.object({
  id: z.number().int().positive(),
  subject: z.string(),
  project: reference,
  status: reference,
  priority: reference,
  parent: z.object({ id: z.number().int().positive() }).optional(),
  assigned_to: reference.optional(),
  updated_on: z.string(),
  description: z.string().optional(),
  journals: z
    .array(
      z.object({
        user: z.object({ name: z.string().optional() }).optional(),
        notes: z.string().nullable().optional(),
        created_on: z.string().optional(),
      }),
    )
    .optional(),
});
import {
  ticketingBase as redmineBase,
  ticketingRequest,
  ticketingWrite,
  TicketWriteFailure,
} from "../http";
export { redmineBase };
async function request<T>(
  context: TicketingSystemContext,
  path: string,
  schema: z.ZodType<T>,
  query: Record<string, string> = {},
): Promise<T> {
  return (await ticketingRequest(context, path, schema, query, "Redmine")).data;
}
async function verify(context: TicketingContext) {
  const user = await request(
    context,
    "users/current.json",
    z.object({ user: z.object({ id: z.number().int().positive() }) }),
  );
  const project = await request(
    context,
    `projects/${encodeURIComponent(context.externalProject)}.json`,
    z.object({ project: reference }),
  );
  return {
    userId: String(user.user.id),
    projectId: String(project.project.id),
    projectName: project.project.name,
  };
}
async function statusCatalog(context: TicketingSystemContext) {
  const result = await request(
    context,
    "issue_statuses.json",
    z.object({ issue_statuses: z.array(reference) }),
  );
  return result.issue_statuses.map((status) => ({
    id: String(status.id),
    name: status.name,
  }));
}
function normalize(
  context: TicketingContext,
  value: z.infer<typeof issue>,
  includeComments = false,
) {
  return {
    id: String(value.id),
    subject: value.subject,
    status: value.status.name,
    priority: value.priority.name,
    ...(value.parent ? { parentId: String(value.parent.id) } : {}),
    updatedAt: value.updated_on,
    url: new URL(`issues/${value.id}`, redmineBase(context.url)).href,
    description: value.description,
    ...(includeComments
      ? {
          comments: (value.journals ?? [])
            .map((entry) => ({
              author: entry.user?.name?.trim() || "",
              body: (entry.notes || "").trim().slice(0, 2000),
              createdAt: entry.created_on || "",
            }))
            .filter((entry) => entry.body)
            .slice(-20),
        }
      : {}),
  };
}
export const redmineProvider: TicketingProvider = {
  id: "redmine",
  supportsHierarchy: true,
  async write(context, input) {
    const person = await verify(context);
    let parentIssueId: number | undefined;
    if (!input.id && input.parentId) {
      if (!/^\d{1,12}$/.test(input.parentId))
        throw new TicketWriteFailure(true);
      parentIssueId = Number(input.parentId);
      if (!Number.isSafeInteger(parentIssueId) || parentIssueId <= 0)
        throw new TicketWriteFailure(true);
    }
    if (input.id && !/^\d{1,15}$/.test(input.id))
      throw new TicketWriteFailure(true);
    const result = await ticketingWrite(
      context,
      input.id ? `issues/${input.id}.json` : "issues.json",
      z.object({ issue: z.object({ id: z.number().int().positive() }) }),
      "Redmine",
      input.id ? "PUT" : "POST",
      {
        issue: {
          subject: input.title,
          description: input.description,
          ...(!input.id
            ? {
                project_id: person.projectId,
                assigned_to_id: person.userId,
                ...(parentIssueId !== undefined
                  ? { parent_issue_id: parentIssueId }
                  : {}),
              }
            : {}),
        },
      },
    );
    const ticketId = input.id || String(result?.issue.id || "");
    return this.detail(context, ticketId);
  },
  async identity(context) {
    const result = await request(
      context,
      "users/current.json",
      z.object({ user: z.object({ id: z.number().int().positive() }) }),
    );
    return { userId: String(result.user.id) };
  },
  async projects(context, input) {
    await this.identity(context);
    const result = await request(
      context,
      "projects.json",
      z.object({
        projects: z.array(reference.extend({ identifier: z.string() })),
        total_count: z.number().int().nonnegative(),
      }),
      {
        name: input.q ? `~${input.q}` : "",
        offset: String((input.page - 1) * 20),
        limit: "20",
      },
    );
    return {
      items: result.projects.map((project) => ({
        id: String(project.id),
        name: project.name,
        identifier: project.identifier,
      })),
      total: result.total_count,
    };
  },
  verify,
  async statuses(context) {
    const identity = await verify(context);
    const catalog = await statusCatalog(context);
    const visible: typeof catalog = [];
    const started = Date.now();
    const unavailable = () =>
      fail(
        502,
        "Impossibile consultare Redmine. Controlla connessione, chiave API e permessi.",
      );
    if (catalog.length > 100) unavailable();
    for (const status of catalog) {
      if (Date.now() - started > 20000) unavailable();
      // Probe each status independently of title, selected status and pagination.
      // A one-row query finds even statuses used only beyond the first page.
      const result = await request(
        context,
        "issues.json",
        z.object({
          issues: z.array(
            issue.pick({ project: true, assigned_to: true, status: true }),
          ),
          total_count: z.number().int().nonnegative(),
        }),
        {
          project_id: identity.projectId,
          subproject_id: "!*",
          assigned_to_id: identity.userId,
          status_id: status.id,
          offset: "0",
          limit: "1",
        },
      );
      if (
        result.total_count > 0 !== result.issues.length > 0 ||
        result.issues.some(
          (value) =>
            String(value.project.id) !== identity.projectId ||
            String(value.assigned_to?.id) !== identity.userId ||
            String(value.status.id) !== status.id,
        )
      )
        fail(502, "La risposta di Redmine non rispetta i filtri richiesti.");
      if (result.total_count > 0) visible.push(status);
    }
    return visible;
  },
  async search(context, input) {
    const identity = await verify(context);
    if (input.statusId) {
      const available = await statusCatalog(context);
      if (!available.some((status) => status.id === input.statusId))
        fail(400, "Lo stato selezionato non è disponibile. Aggiorna i filtri.");
    }
    const result = await request(
      context,
      "issues.json",
      z.object({
        issues: z.array(issue),
        total_count: z.number().int().nonnegative(),
      }),
      {
        project_id: identity.projectId,
        subproject_id: "!*",
        assigned_to_id: identity.userId,
        status_id: input.statusId || "*",
        subject: input.q ? `~${input.q}` : "",
        sort: "updated_on:desc,id:desc",
        offset: String((input.page - 1) * input.pageSize),
        limit: String(input.pageSize),
      },
    );
    // Never trust an upstream response to broaden the local project's scope.
    if (
      result.issues.some(
        (v) =>
          String(v.project.id) !== identity.projectId ||
          String(v.assigned_to?.id) !== identity.userId ||
          (!!input.statusId && String(v.status.id) !== input.statusId),
      )
    )
      fail(502, "La risposta di Redmine non rispetta i filtri richiesti.");
    return {
      items: result.issues.map((v) => normalize(context, v)),
      total: result.total_count,
      projectName: identity.projectName,
      projectUrl: new URL(
        `projects/${identity.projectId}`,
        redmineBase(context.url),
      ).href,
    };
  },
  async detail(context, id, options) {
    if (!/^\d{1,15}$/.test(id)) fail(400, "Identificativo ticket non valido.");
    const identity = await verify(context);
    const result = await request(
      context,
      `issues/${id}.json`,
      z.object({ issue }),
      options?.includeComments ? { include: "journals" } : {},
    );
    if (
      String(result.issue.project.id) !== identity.projectId ||
      String(result.issue.assigned_to?.id) !== identity.userId
    )
      fail(404, "Ticket non trovato.");
    return normalize(context, result.issue, !!options?.includeComments);
  },
};
