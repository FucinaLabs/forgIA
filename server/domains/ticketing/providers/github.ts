import { z } from "zod";
import type {
  TicketingContext,
  TicketingSystemContext,
  TicketingProvider,
} from "../provider";
import {
  ticketingBase,
  ticketingRequest,
  ticketingWrite,
  TicketWriteFailure,
} from "../http";
import { fail } from "../../../lib/security";

const positiveId = z.number().int().positive().safe();
const repositoryName = z
  .string()
  .regex(/^[a-zA-Z0-9_-]{1,100}\/[a-zA-Z0-9_.-]{1,100}$/)
  .refine((value) => ![".", ".."].includes(value.split("/")[1]!));
const repository = z.object({
  id: positiveId,
  full_name: repositoryName,
  has_issues: z.boolean().optional(),
});
const user = z.object({
  id: positiveId,
  login: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
});
const issue = z.object({
  id: positiveId.optional(),
  number: positiveId,
  title: z.string(),
  state: z.enum(["open", "closed"]),
  assignees: z.array(z.object({ id: positiveId })),
  repository_url: z.string().url(),
  updated_at: z.string(),
  body: z.string().nullable().optional(),
  pull_request: z.unknown().optional(),
});
const states = [
  { id: "closed", name: "Closed" },
  { id: "open", name: "Open" },
];

export function githubBase(raw: string) {
  const base = new URL(ticketingBase(raw));
  if (["github.com", "api.github.com"].includes(base.hostname)) {
    if (base.pathname !== "/" || base.port)
      fail(
        400,
        "Inserisci l’URL dell’istanza GitHub, senza percorso di repository o API.",
      );
    return "https://github.com/";
  }
  return base.href;
}
function apiBase(raw: string) {
  const site = githubBase(raw);
  return site === "https://github.com/"
    ? "https://api.github.com/"
    : new URL("api/v3/", site).href;
}
const request = <T>(
  context: TicketingSystemContext,
  path: string,
  schema: z.ZodType<T>,
  query: Record<string, string> = {},
) =>
  ticketingRequest(
    { ...context, url: apiBase(context.url) },
    path,
    schema,
    query,
    "GitHub",
  );
async function identity(context: TicketingSystemContext) {
  const result = await request(context, "user", user);
  return { userId: String(result.data.id), login: result.data.login };
}
async function verify(context: TicketingContext) {
  if (!repositoryName.safeParse(context.externalProject).success)
    fail(400, "Repository GitHub non valido.");
  const person = await identity(context);
  const result = await request(
    context,
    `repos/${context.externalProject}`,
    repository,
  );
  if (
    result.data.full_name.toLowerCase() !==
      context.externalProject.toLowerCase() ||
    result.data.has_issues === false
  )
    fail(502, "Repository GitHub non accessibile o issue disabilitate.");
  return {
    ...person,
    projectId: result.data.full_name,
    projectName: result.data.full_name,
  };
}
/** Text only: quoted terms cannot inject repo/assignee/OR search qualifiers. */
function searchText(value: string) {
  const text = value.replace(/["\\\x00-\x1f\x7f]/g, " ").trim();
  return text ? `"${text}"` : "";
}
function complete<T>(result: {
  total_count: number;
  incomplete_results: boolean;
  items: T[];
}) {
  if (result.incomplete_results)
    fail(
      502,
      "GitHub ha restituito una ricerca incompleta. Restringi la ricerca e riprova.",
    );
  if (result.total_count > 1000)
    fail(
      400,
      "GitHub restituisce al massimo 1000 risultati. Affina la ricerca o filtra lo stato.",
    );
  return result;
}
function normalize(
  context: TicketingContext,
  fullName: string,
  value: z.infer<typeof issue>,
) {
  return {
    id: String(value.number),
    subject: value.title,
    status: states.find((state) => state.id === value.state)!.name,
    priority: "",
    updatedAt: value.updated_at,
    description: value.body ?? undefined,
    url: new URL(`${fullName}/issues/${value.number}`, githubBase(context.url))
      .href,
  };
}
function validIssue(
  context: TicketingContext,
  current: Awaited<ReturnType<typeof verify>>,
  value: z.infer<typeof issue>,
) {
  return (
    value.pull_request === undefined &&
    value.repository_url.toLowerCase() ===
      new URL(
        `repos/${current.projectId}`,
        apiBase(context.url),
      ).href.toLowerCase() &&
    value.assignees.some((person) => String(person.id) === current.userId)
  );
}
export const githubProvider: TicketingProvider = {
  id: "github",
  supportsHierarchy: true,
  async write(context, input) {
    if (input.id && !/^\d{1,15}$/.test(input.id))
      throw new TicketWriteFailure(true);
    if (!input.id && input.parentId && !/^\d{1,12}$/.test(input.parentId))
      throw new TicketWriteFailure(true);
    const current = await verify(context);
    const result = await ticketingWrite(
      { ...context, url: apiBase(context.url) },
      `repos/${current.projectId}/issues${input.id ? `/${input.id}` : ""}`,
      issue,
      "GitHub",
      input.id ? "PATCH" : "POST",
      {
        title: input.title,
        body: input.description,
        ...(!input.id ? { assignees: [current.login] } : {}),
      },
    );
    if (!input.id && input.parentId && result?.id) {
      try {
        await ticketingWrite(
          { ...context, url: apiBase(context.url) },
          `repos/${current.projectId}/issues/${input.parentId}/sub_issues`,
          z.unknown(),
          "GitHub",
          "POST",
          { sub_issue_id: result.id },
        );
      } catch (error) {
        if (
          error instanceof TicketWriteFailure &&
          error.rejected &&
          input.parentUrl &&
          result.number
        ) {
          await ticketingWrite(
            { ...context, url: apiBase(context.url) },
            `repos/${current.projectId}/issues/${result.number}`,
            issue,
            "GitHub",
            "PATCH",
            {
              title: input.title,
              body: `Parte del ticket principale: ${input.parentUrl}\n\n${input.description}`,
            },
          );
        } else {
          throw error;
        }
      }
    }
    return this.detail(context, input.id || String(result?.number || ""));
  },
  identity,
  verify,
  async projects(context, input) {
    await identity(context);
    if (input.q) {
      if (input.page > 50)
        fail(
          400,
          "GitHub restituisce al massimo 1000 risultati. Affina la ricerca o filtra lo stato.",
        );
      const result = await request(
        context,
        "search/repositories",
        z.object({
          total_count: z.number().int().nonnegative(),
          incomplete_results: z.boolean(),
          items: z.array(repository),
        }),
        {
          q: `${searchText(input.q)} in:name fork:true`,
          page: String(input.page),
          per_page: "20",
        },
      );
      const data = complete(result.data);
      return {
        items: data.items.map((value) => ({
          id: value.full_name,
          name: value.full_name,
          identifier: value.full_name,
        })),
        total: data.total_count,
        hasMore: input.page * 20 < data.total_count,
      };
    }
    const result = await request(context, "user/repos", z.array(repository), {
      page: String(input.page),
      per_page: "20",
      sort: "full_name",
      direction: "asc",
    });
    return {
      items: result.data.map((value) => ({
        id: value.full_name,
        name: value.full_name,
        identifier: value.full_name,
      })),
      total: null,
      hasMore: /rel="?next"?/.test(result.headers.get("link") ?? ""),
    };
  },
  async statuses(context) {
    await verify(context);
    return states.map((value) => ({ ...value }));
  },
  async search(context, input) {
    if (input.statusId && !states.some((state) => state.id === input.statusId))
      fail(400, "Lo stato selezionato non è disponibile. Aggiorna i filtri.");
    if (input.page * input.pageSize > 1000)
      fail(
        400,
        "GitHub restituisce al massimo 1000 risultati. Affina la ricerca o filtra lo stato.",
      );
    const current = await verify(context);
    const q = [
      `repo:${current.projectId}`,
      `assignee:${current.login}`,
      "is:issue",
      input.statusId ? `is:${input.statusId}` : "",
      searchText(input.q),
      "in:title",
    ]
      .filter(Boolean)
      .join(" ");
    const result = await request(
      context,
      "search/issues",
      z.object({
        total_count: z.number().int().nonnegative(),
        incomplete_results: z.boolean(),
        items: z.array(issue),
      }),
      {
        q,
        page: String(input.page),
        per_page: String(input.pageSize),
        sort: "updated",
        order: "desc",
      },
    );
    const data = complete(result.data);
    if (
      data.items.some(
        (value) =>
          !validIssue(context, current, value) ||
          (!!input.statusId && value.state !== input.statusId),
      )
    )
      fail(502, "La risposta di GitHub non rispetta i filtri richiesti.");
    return {
      items: data.items.map((value) =>
        normalize(context, current.projectId, value),
      ),
      total: data.total_count,
      projectName: current.projectName,
      projectUrl: new URL(current.projectId, githubBase(context.url)).href,
      hasMore: input.page * input.pageSize < data.total_count,
    };
  },
  async detail(context, id, options) {
    if (!/^\d{1,15}$/.test(id)) fail(400, "Identificativo ticket non valido.");
    const current = await verify(context);
    const result = await request(
      context,
      `repos/${current.projectId}/issues/${id}`,
      issue,
    );
    if (
      String(result.data.number) !== id ||
      !validIssue(context, current, result.data)
    )
      fail(404, "Ticket non trovato.");
    const normalized = normalize(context, current.projectId, result.data);
    if (!options?.includeComments) return normalized;
    try {
      const readPage = async (page: number) => {
        const result = await request(
          context,
          `repos/${current.projectId}/issues/${id}/comments`,
          z.array(
            z.object({
              body: z.string().nullable().optional(),
              created_at: z.string().optional(),
              user: z
                .object({ login: z.string().optional() })
                .nullable()
                .optional(),
            }),
          ),
          { per_page: "100", page: String(page) },
        );
        return result;
      };
      const first = await readPage(1);
      // Only extract the page number; never follow an upstream URL with credentials.
      const last = first.headers
        .get("link")
        ?.split(",")
        .find((part) => /rel="?last"?/.test(part));
      const lastPage = last ? Number(last.match(/[?&]page=(\d+)/)?.[1]) : 1;
      if (!Number.isSafeInteger(lastPage) || lastPage < 1 || lastPage > 10000)
        fail(502, "Paginazione commenti non valida.");
      const comments = [];
      const deadline = Date.now() + 30000;
      for (
        let page = lastPage, scanned = 0;
        page >= 1 &&
        scanned < 20 &&
        comments.length < 20 &&
        Date.now() < deadline;
        page--, scanned++
      ) {
        const result = page === 1 ? first : await readPage(page);
        comments.push(
          ...result.data
            .slice()
            .reverse()
            .map((entry) => ({
              author: entry.user?.login?.trim() || "",
              body: (entry.body || "").trim().slice(0, 2000),
              createdAt: entry.created_at || "",
            }))
            .filter((entry) => entry.body),
        );
      }
      return { ...normalized, comments: comments.slice(0, 20).reverse() };
    } catch {
      return { ...normalized, comments: [] };
    }
  },
};
