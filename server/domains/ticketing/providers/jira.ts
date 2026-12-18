import { createHash } from "node:crypto";
import { z } from "zod";
import type {
  TicketingProvider,
  TicketingContext,
  TicketingSystemContext,
} from "../provider";
import { jiraBase, jiraRequest } from "../jira-http";
import { jiraToMarkdown, markdownToJira } from "../jira-adf";
import { TicketWriteFailure } from "../http";
import { fail } from "../../../lib/security";

const id = z.string().regex(/^\d{1,15}$/);
const project = z.object({
  id,
  key: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  name: z.string(),
});
const reference = z.object({ id, name: z.string() });
const issue = z.object({
  id,
  key: z.string(),
  fields: z.object({
    summary: z.string(),
    project: z.object({ id }),
    assignee: z.object({ accountId: z.string() }).nullable(),
    status: reference,
    priority: z.object({ name: z.string() }).nullable().optional(),
    parent: z.object({ id: z.string() }).nullable().optional(),
    updated: z.string(),
    description: z.unknown().optional(),
    comment: z
      .object({
        total: z.number().int().nonnegative().optional(),
        comments: z
          .array(
            z.object({
              author: z
                .object({ displayName: z.string().optional() })
                .nullable()
                .optional(),
              body: z.unknown().optional(),
              created: z.string().optional(),
            }),
          )
          .optional(),
      })
      .optional(),
  }),
});
async function request<T>(
  context: TicketingSystemContext,
  path: string,
  schema: z.ZodType<T>,
  query: Record<string, string> = {},
) {
  return (await jiraRequest(context, path, schema, query))!;
}
function quote(value: string) {
  return `"${value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/[\x00-\x1f\x7f]/g, " ")}"`;
}
async function identity(context: TicketingSystemContext) {
  const person = await request(
    context,
    "myself",
    z.object({ accountId: z.string().min(1).max(200) }),
  );
  return { userId: person.accountId };
}
const jiraIssueTypeSchema = z.object({
  id,
  name: z.string(),
  subtask: z.boolean().optional(),
  hierarchyLevel: z.number().optional(),
});
async function jiraIssueTypeMeta(context: TicketingContext) {
  if (!id.safeParse(context.externalProject).success)
    fail(400, "Progetto Jira non valido.");
  const result = await request(
    context,
    `issue/createmeta/${context.externalProject}/issuetypes`,
    z.object({
      issueTypes: z.array(jiraIssueTypeSchema),
      total: z.number().optional(),
      isLast: z.boolean().optional(),
    }),
    { maxResults: "100" },
  );
  if (result.isLast === false || (result.total ?? 0) > result.issueTypes.length)
    fail(
      422,
      "Il progetto Jira contiene troppi tipi di issue per questo collegamento.",
    );
  return result.issueTypes;
}
export async function jiraIssueTypes(context: TicketingContext) {
  return (await jiraIssueTypeMeta(context))
    .filter((type) => !type.subtask)
    .map((type) => ({ id: type.id, name: type.name }));
}
async function jiraIssueTypeUsable(
  context: TicketingContext,
  issueTypeId: string,
  allowParentField: boolean,
) {
  const fields = await request(
    context,
    `issue/createmeta/${context.externalProject}/issuetypes/${issueTypeId}`,
    z.object({
      fields: z.array(
        z.object({
          fieldId: z.string(),
          required: z.boolean(),
          hasDefaultValue: z.boolean().optional(),
        }),
      ),
      total: z.number().optional(),
      isLast: z.boolean().optional(),
    }),
    { maxResults: "100" },
  );
  const allowedRequired = [
    "project",
    "issuetype",
    "summary",
    "description",
    "assignee",
    ...(allowParentField ? ["parent"] : []),
  ];
  return (
    fields.isLast !== false &&
    (fields.total ?? 0) <= fields.fields.length &&
    fields.fields.some((field) => field.fieldId === "assignee") &&
    (!allowParentField ||
      fields.fields.some((field) => field.fieldId === "parent")) &&
    !fields.fields.some(
      (field) =>
        field.required &&
        !field.hasDefaultValue &&
        !allowedRequired.includes(field.fieldId),
    )
  );
}
async function verify(context: TicketingContext) {
  if (!id.safeParse(context.externalProject).success)
    fail(400, "Progetto Jira non valido.");
  const person = await identity(context);
  const current = await request(
    context,
    `project/${context.externalProject}`,
    project,
  );
  if (current.id !== context.externalProject)
    fail(502, "La risposta di Jira non rispetta i filtri richiesti.");
  return {
    ...person,
    projectId: current.id,
    projectName: current.name,
    projectKey: current.key,
  };
}
function normalize(
  context: TicketingContext,
  value: z.infer<typeof issue>,
  detail = false,
  includeComments = false,
) {
  let description: string | undefined;
  if (detail) {
    try {
      description = jiraToMarkdown(value.fields.description);
    } catch {
      fail(
        422,
        "La descrizione Jira contiene elementi non supportati. Modifica il ticket in Jira prima di avviare l’intervista.",
      );
    }
  }
  const comments = includeComments
    ? (value.fields.comment?.comments ?? [])
        .map((entry) => {
          let body = "";
          try {
            body =
              typeof entry.body === "string"
                ? entry.body
                : jiraToMarkdown(entry.body);
          } catch {
            body = "";
          }
          return {
            author: entry.author?.displayName?.trim() || "",
            body: body.trim().slice(0, 2000),
            createdAt: entry.created || "",
          };
        })
        .filter((entry) => entry.body)
        .slice(-20)
    : undefined;
  return {
    id: value.id,
    subject: value.fields.summary,
    status: value.fields.status.name,
    priority: value.fields.priority?.name ?? "",
    ...(value.fields.parent ? { parentId: value.fields.parent.id } : {}),
    updatedAt: value.fields.updated,
    url: new URL(
      `browse/${encodeURIComponent(value.key)}`,
      jiraBase(context.url),
    ).href,
    ...(detail
      ? {
          description,
          revisionTag: createHash("sha256")
            .update(JSON.stringify(value.fields.description ?? null))
            .digest("hex"),
          ...(includeComments ? { comments } : {}),
        }
      : {}),
  };
}
const valid = (
  context: TicketingContext,
  userId: string,
  value: z.infer<typeof issue>,
) =>
  value.fields.project.id === context.externalProject &&
  value.fields.assignee?.accountId === userId;

export const jiraProvider: TicketingProvider = {
  id: "jira",
  supportsHierarchy: true,
  identity,
  verify,
  async projects(context, input) {
    await identity(context);
    const result = await request(
      context,
      "project/search",
      z.object({
        values: z.array(project),
        total: z.number().int().nonnegative(),
        isLast: z.boolean(),
      }),
      {
        query: input.q,
        startAt: String((input.page - 1) * 20),
        maxResults: "20",
        orderBy: "name",
      },
    );
    return {
      items: result.values.map((p) => ({
        id: p.id,
        name: `${p.name} (${p.key})`,
        identifier: p.key,
      })),
      total: result.total,
      hasMore: !result.isLast,
    };
  },
  async statuses(context) {
    await verify(context);
    const types = await request(
      context,
      `project/${context.externalProject}/statuses`,
      z.array(z.object({ statuses: z.array(reference) })),
    );
    return [
      ...new Map(
        types
          .flatMap((type) => type.statuses)
          .map((status) => [status.id, status]),
      ).values(),
    ];
  },
  async search(context, input) {
    if (input.page > 20)
      fail(400, "Affina la ricerca Jira per consultare altri risultati.");
    const current = await verify(context);
    if (
      input.statusId &&
      !(await this.statuses(context)).some(
        (status) => status.id === input.statusId,
      )
    )
      fail(400, "Lo stato selezionato non è disponibile. Aggiorna i filtri.");
    const terms = [
      `project = ${context.externalProject}`,
      `assignee = ${quote(current.userId)}`,
      ...(input.statusId ? [`status = ${quote(input.statusId)}`] : []),
      ...(input.q
        ? [
            `summary ~ ${quote(input.q.replace(/[+\-&|!(){}\[\]^~*?:/\\"]/g, " "))}`,
          ]
        : []),
    ];
    const jql = `${terms.join(" AND ")} ORDER BY updated DESC, id DESC`;
    let cursor = "";
    const started = Date.now();
    const seen = new Set<string>();
    const cursors = new Set<string>();
    let selected: z.infer<typeof issue>[] | undefined;
    let hasMore = false;
    let total: number | null = null;
    let stable = true;
    // Jira's enhanced search has no exact total. Traverse the bounded result
    // set to count it; never expose a partial count as a complete total.
    for (let page = 1; page <= 20; page++) {
      if (Date.now() - started > 20000) {
        if (selected) break;
        fail(400, "Affina la ricerca Jira per consultare altri risultati.");
      }
      let result;
      try {
        result = await request(
          context,
          "search/jql",
          z.object({
            issues: z.array(issue),
            nextPageToken: z.string().optional(),
            isLast: z.boolean(),
          }),
          {
            jql,
            maxResults: String(input.pageSize),
            nextPageToken: cursor,
            fields: "summary,project,assignee,status,priority,updated",
          },
        );
      } catch (error) {
        if (selected) break; // Counting must not discard an already read page.
        throw error;
      }
      if (
        result.issues.some(
          (value) =>
            !valid(context, current.userId, value) ||
            (input.statusId && value.fields.status.id !== input.statusId),
        )
      )
        fail(502, "La risposta di Jira non rispetta i filtri richiesti.");
      for (const value of result.issues) {
        if (seen.has(value.id)) stable = false;
        seen.add(value.id);
      }
      if (page === input.page) {
        selected = result.issues;
        hasMore = !result.isLast;
      }
      if (result.isLast) {
        total = stable ? seen.size : null;
        selected ??= [];
        break;
      }
      if (!result.nextPageToken || cursors.has(result.nextPageToken))
        fail(502, "La risposta di Jira non rispetta i filtri richiesti.");
      cursors.add(result.nextPageToken);
      cursor = result.nextPageToken;
    }
    if (!selected)
      fail(400, "Affina la ricerca Jira per consultare altri risultati.");
    return {
      items: selected.map((value) => normalize(context, value)),
      total,
      hasMore,
      projectName: current.projectName,
      projectUrl: new URL(`browse/${current.projectKey}`, jiraBase(context.url))
        .href,
    };
  },
  async detail(context, ticketId, options) {
    if (!id.safeParse(ticketId).success)
      fail(400, "Identificativo ticket non valido.");
    const current = await verify(context);
    const result = await request(context, `issue/${ticketId}`, issue, {
      fields: options?.includeComments
        ? "summary,project,assignee,status,priority,updated,description,comment"
        : "summary,project,assignee,status,priority,updated,description",
    });
    if (result.id !== ticketId || !valid(context, current.userId, result))
      fail(404, "Ticket non trovato.");
    if (options?.includeComments && result.fields.comment) {
      const total = result.fields.comment.total ?? 0;
      const loaded = result.fields.comment.comments?.length ?? 0;
      if (total > loaded) {
        const paged = await request(
          context,
          `issue/${ticketId}/comment`,
          z.object({
            comments: z.array(
              z.object({
                author: z
                  .object({ displayName: z.string().optional() })
                  .nullable()
                  .optional(),
                body: z.unknown().optional(),
                created: z.string().optional(),
              }),
            ),
          }),
          {
            startAt: String(Math.max(0, total - 20)),
            maxResults: "20",
          },
        );
        result.fields.comment.comments = paged.comments;
      }
    }
    return normalize(context, result, true, !!options?.includeComments);
  },
  async write(context, input) {
    let current: Awaited<ReturnType<typeof verify>>;
    let targetIssueTypeId = context.issueTypeId || "";
    let parentFieldId: string | undefined;
    let descriptionText = input.description;
    try {
      current = await verify(context);
      if (input.id && !id.safeParse(input.id).success)
        throw new TicketWriteFailure(true);
      if (!input.id) {
        if (!context.issueTypeId) throw new TicketWriteFailure(true);
        if (!input.hierarchyRole) {
          if (!(await jiraIssueTypeUsable(context, context.issueTypeId, false)))
            throw new TicketWriteFailure(true);
        } else if (input.hierarchyRole === "parent") {
          const issueTypes = await jiraIssueTypeMeta(context);
          const epic = issueTypes.find(
            (type) =>
              !type.subtask &&
              (type.hierarchyLevel === 1 || /^epic$/i.test(type.name.trim())),
          );
          if (epic && (await jiraIssueTypeUsable(context, epic.id, false)))
            targetIssueTypeId = epic.id;
          else if (
            !(await jiraIssueTypeUsable(context, context.issueTypeId, false))
          )
            throw new TicketWriteFailure(true);
        } else if (input.hierarchyRole === "child" && input.parentId) {
          if (!id.safeParse(input.parentId).success)
            throw new TicketWriteFailure(true);
          const parent = await request(
            context,
            `issue/${input.parentId}`,
            z.object({
              id,
              fields: z.object({ issuetype: jiraIssueTypeSchema }),
            }),
            { fields: "issuetype" },
          );
          const parentIsEpic =
            parent.fields.issuetype.hierarchyLevel === 1 ||
            /^epic$/i.test(parent.fields.issuetype.name.trim());
          if (parentIsEpic) {
            if (
              !(await jiraIssueTypeUsable(context, context.issueTypeId, true))
            )
              throw new TicketWriteFailure(true);
            parentFieldId = input.parentId;
          } else {
            const issueTypes = await jiraIssueTypeMeta(context);
            for (const candidate of issueTypes.filter((type) => type.subtask)) {
              if (await jiraIssueTypeUsable(context, candidate.id, true)) {
                targetIssueTypeId = candidate.id;
                parentFieldId = input.parentId;
                break;
              }
            }
            if (!parentFieldId) {
              if (
                !(await jiraIssueTypeUsable(
                  context,
                  context.issueTypeId,
                  false,
                ))
              )
                throw new TicketWriteFailure(true);
              if (input.parentUrl)
                descriptionText = `Parte del ticket principale: ${input.parentUrl}\n\n${descriptionText}`;
            }
          }
        } else throw new TicketWriteFailure(true);
      }
    } catch (error) {
      if (error instanceof TicketWriteFailure) throw error;
      const status = (error as { statusCode?: number }).statusCode;
      if (typeof status === "number")
        throw new TicketWriteFailure(
          status >= 400 && status < 500 && status !== 408,
          "http-response",
          status,
        );
      throw new TicketWriteFailure(false);
    }
    const result = await jiraRequest(
      context,
      input.id ? `issue/${input.id}` : "issue",
      z.object({ id }),
      {},
      {
        method: input.id ? "PUT" : "POST",
        value: {
          fields: {
            summary: input.title,
            description: markdownToJira(descriptionText),
            ...(!input.id
              ? {
                  project: { id: current.projectId },
                  issuetype: { id: targetIssueTypeId },
                  assignee: { accountId: current.userId },
                  ...(parentFieldId ? { parent: { id: parentFieldId } } : {}),
                }
              : {}),
          },
        },
      },
    );
    return this.detail(context, input.id ?? result?.id ?? "");
  },
};
