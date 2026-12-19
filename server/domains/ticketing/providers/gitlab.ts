import { z } from "zod";
import type {
  TicketingContext,
  TicketingSystemContext,
  TicketingProvider,
} from "../provider";
import {
  TicketWriteFailure,
  ticketingBase,
  ticketingRequest,
  ticketingWrite,
} from "../http";
import { fail } from "../../../lib/security";

const id = z.number().int().positive().safe();
const project = z.object({
  id,
  name_with_namespace: z.string(),
  path_with_namespace: z.string(),
  issues_enabled: z.boolean().optional(),
});
const issue = z.object({
  iid: id,
  lock_version: z.number().int().nonnegative().safe().optional(),
  project_id: id,
  title: z.string(),
  state: z.enum(["opened", "closed"]),
  assignees: z.array(z.object({ id })),
  updated_at: z.string(),
  description: z.string().nullable().optional(),
});
const states = [
  { id: "closed", name: "Closed" },
  { id: "opened", name: "Open" },
];
const request = <T>(
  context: TicketingSystemContext,
  path: string,
  schema: z.ZodType<T>,
  query: Record<string, string> = {},
) => ticketingRequest(context, `api/v4/${path}`, schema, query, "GitLab");

async function identity(context: TicketingSystemContext) {
  const result = await request(context, "user", z.object({ id }));
  return { userId: String(result.data.id) };
}
async function verify(context: TicketingContext) {
  if (!/^\d{1,15}$/.test(context.externalProject))
    fail(400, "Identificativo progetto GitLab non valido.");
  const user = await identity(context);
  const result = await request(
    context,
    `projects/${context.externalProject}`,
    project,
  );
  if (
    String(result.data.id) !== context.externalProject ||
    result.data.issues_enabled === false
  )
    fail(502, "Progetto GitLab non accessibile o issue disabilitate.");
  const segments = result.data.path_with_namespace.split("/");
  if (
    segments.some(
      (part) =>
        !part ||
        part === "." ||
        part === ".." ||
        /[\x00-\x20\x7f\\?#]/.test(part),
    )
  )
    fail(502, "Risposta GitLab non valida.");
  return {
    ...user,
    projectId: String(result.data.id),
    projectName: result.data.name_with_namespace,
    path: segments.map(encodeURIComponent).join("/"),
  };
}
function pagination(
  headers: Headers,
  count: number,
  page: number,
  pageSize: number,
) {
  const raw = headers.get("x-total");
  const total =
    raw !== null && /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw))
      ? Number(raw)
      : null;
  const next = headers.get("x-next-page");
  // Never follow a Link URL: only infer whether another page exists on the same endpoint.
  const link = headers.get("link") ?? "";
  const hasMore =
    total !== null
      ? page * pageSize < total
      : next !== null
        ? /^\d+$/.test(next) && Number(next) > page
        : /rel="?next"?/.test(link) || count === pageSize;
  return { total, hasMore };
}
function normalize(
  context: TicketingContext,
  path: string,
  value: z.infer<typeof issue>,
) {
  return {
    id: String(value.iid),
    lockVersion: value.lock_version,
    subject: value.title,
    status: states.find((state) => state.id === value.state)!.name,
    priority: "",
    updatedAt: value.updated_at,
    description: value.description ?? undefined,
    url: new URL(`${path}/-/issues/${value.iid}`, ticketingBase(context.url))
      .href,
  };
}
export const gitlabProvider: TicketingProvider = {
  id: "gitlab",
  supportsHierarchy: false,
  async write(context, input) {
    if (input.id && !/^\d{1,15}$/.test(input.id))
      throw new TicketWriteFailure(true);
    const current = await verify(context);
    const result = await ticketingWrite(
      context,
      `api/v4/projects/${current.projectId}/issues${input.id ? `/${input.id}` : ""}`,
      issue,
      "GitLab",
      input.id ? "PUT" : "POST",
      {
        ...(input.id && input.expectedVersion !== undefined
          ? { lock_version: input.expectedVersion }
          : {}),
        title: input.title,
        description: input.description,
        ...(!input.id ? { assignee_ids: [Number(current.userId)] } : {}),
      },
    );
    return this.detail(context, input.id || String(result?.iid || ""));
  },
  identity,
  verify,
  async projects(context, input) {
    await identity(context);
    const result = await request(context, "projects", z.array(project), {
      search: input.q,
      page: String(input.page),
      per_page: "20",
      order_by: "name",
      sort: "asc",
    });
    return {
      items: result.data.map((value) => ({
        id: String(value.id),
        name: value.name_with_namespace,
        identifier: value.path_with_namespace,
      })),
      ...pagination(result.headers, result.data.length, input.page, 20),
    };
  },
  async statuses(context) {
    await verify(context);
    return states.map((state) => ({ ...state }));
  },
  async search(context, input) {
    if (input.statusId && !states.some((state) => state.id === input.statusId))
      fail(400, "Lo stato selezionato non è disponibile. Aggiorna i filtri.");
    const current = await verify(context);
    const result = await request(
      context,
      `projects/${current.projectId}/issues`,
      z.array(issue),
      {
        scope: "all",
        assignee_id: current.userId,
        state: input.statusId || "all",
        search: input.q,
        ...(input.q ? { in: "title" } : {}),
        order_by: "updated_at",
        sort: "desc",
        page: String(input.page),
        per_page: String(input.pageSize),
      },
    );
    if (
      result.data.some(
        (value) =>
          String(value.project_id) !== current.projectId ||
          !value.assignees.some(
            (person) => String(person.id) === current.userId,
          ) ||
          (!!input.statusId && value.state !== input.statusId),
      )
    )
      fail(502, "La risposta di GitLab non rispetta i filtri richiesti.");
    return {
      items: result.data.map((value) =>
        normalize(context, current.path, value),
      ),
      projectName: current.projectName,
      projectUrl: new URL(current.path, ticketingBase(context.url)).href,
      ...pagination(
        result.headers,
        result.data.length,
        input.page,
        input.pageSize,
      ),
    };
  },
  async detail(context, ticketId, options) {
    if (!/^\d{1,15}$/.test(ticketId))
      fail(400, "Identificativo ticket non valido.");
    const current = await verify(context);
    const result = await request(
      context,
      `projects/${current.projectId}/issues/${ticketId}`,
      issue,
    );
    if (
      String(result.data.iid) !== ticketId ||
      String(result.data.project_id) !== current.projectId ||
      !result.data.assignees.some(
        (person) => String(person.id) === current.userId,
      )
    )
      fail(404, "Ticket non trovato.");
    const normalized = normalize(context, current.path, result.data);
    if (!options?.includeComments) return normalized;
    try {
      const comments = [];
      const deadline = Date.now() + 30000;
      for (
        let page = 1;
        page <= 20 && comments.length < 20 && Date.now() < deadline;
        page++
      ) {
        const notes = await request(
          context,
          `projects/${current.projectId}/issues/${ticketId}/notes`,
          z.array(
            z.object({
              system: z.boolean().optional(),
              body: z.string().nullable().optional(),
              created_at: z.string().optional(),
              author: z
                .object({
                  name: z.string().optional(),
                  username: z.string().optional(),
                })
                .nullable()
                .optional(),
            }),
          ),
          {
            per_page: "30",
            sort: "desc",
            order_by: "created_at",
            page: String(page),
          },
        );
        comments.push(
          ...notes.data
            .filter((entry) => !entry.system)
            .map((entry) => ({
              author:
                entry.author?.name?.trim() ||
                entry.author?.username?.trim() ||
                "",
              body: (entry.body || "").trim().slice(0, 2000),
              createdAt: entry.created_at || "",
            }))
            .filter((entry) => entry.body),
        );
        if (notes.data.length < 30) break;
      }
      return { ...normalized, comments: comments.slice(0, 20).reverse() };
    } catch {
      return { ...normalized, comments: [] };
    }
  },
};
