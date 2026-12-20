import assert from "node:assert/strict";
import { test, mock } from "node:test";
import { implementationCreateSchema } from "../../shared/schemas/implementations";
import { jiraProvider } from "../../server/domains/ticketing/providers/jira";
import { jiraBase } from "../../server/domains/ticketing/jira-http";
import {
  jiraToMarkdown,
  markdownToJira,
} from "../../server/domains/ticketing/jira-adf";
import { TicketWriteFailure } from "../../server/domains/ticketing/http";

const context = {
  url: "https://demo.atlassian.net/",
  key: "synthetic-token",
  apiUrl:
    "https://api.atlassian.com/ex/jira/2a73508c-c986-49a7-8fa4-d002322ffec2/rest/api/3/",
  externalProject: "10000",
  issueTypeId: "10001",
};
const ticket = {
  id: "50001",
  key: "FIX-1",
  fields: {
    summary: "Fixture",
    project: { id: "10000" },
    assignee: { accountId: "synthetic-person" },
    status: { id: "1", name: "Open" },
    updated: "2026-01-01",
    description: markdownToJira("Description"),
  },
};
test("Jira site, Markdown and ADF preserve content without active HTML", () => {
  assert.equal(jiraBase(context.url), context.url);
  for (const url of [
    "http://demo.atlassian.net",
    "https://demo.atlassian.net.evil.test",
    "https://secret@demo.atlassian.net",
    "https://demo.atlassian.net/path",
  ])
    assert.throws(() => jiraBase(url));
  const markdown =
    "# Heading\n\n**Strong** and *emphasis*\n\n- first\n- second\n\n```ts\nconst x = 1;\n```\n\n<script>alert(1)</script>";
  const adf = markdownToJira(markdown);
  assert.equal(adf.type, "doc");
  const result = jiraToMarkdown(adf);
  assert.match(result, /# Heading/);
  assert.match(result, /\*\*Strong\*\*/);
  assert.match(result, /- first/);
  assert.match(result, /const x = 1/);
  assert.ok(!result.includes("<script>"));
  assert.throws(
    () =>
      jiraToMarkdown({ type: "doc", version: 1, content: [{ type: "media" }] }),
    /unsupported/,
  );
});

test("Jira reads are scoped and writes use ADF and the selected issue type", async () => {
  let requiredCustomField = false,
    writeCount = 0;
  let write:
    | {
        fields: {
          issuetype: { id: string };
          assignee: { accountId: string };
          description: { type: string };
        };
      }
    | undefined;
  const fetch = mock.method(
    globalThis,
    "fetch",
    async (raw: string, options?: RequestInit) => {
      const url = new URL(raw);
      assert.equal(url.origin, "https://api.atlassian.com");
      assert.equal(
        (options?.headers as Record<string, string>).authorization,
        "Bearer synthetic-token",
      );
      const path = url.pathname.split("/rest/api/3/")[1];
      if (path === "myself")
        return Response.json({ accountId: "synthetic-person" });
      if (path === "project/10000")
        return Response.json({ id: "10000", key: "FIX", name: "Fixture" });
      if (path === "issue/createmeta/10000/issuetypes")
        return Response.json({
          issueTypes: [{ id: "10001", name: "Task" }],
          total: 1,
        });
      if (path === "issue/createmeta/10000/issuetypes/10001")
        return Response.json({
          fields: [
            { fieldId: "assignee", required: true },
            ...(requiredCustomField
              ? [
                  {
                    fieldId: "customfield_1",
                    required: true,
                    hasDefaultValue: false,
                  },
                ]
              : []),
          ],
          total: requiredCustomField ? 2 : 1,
        });
      if (path === "search/jql") {
        assert.match(
          url.searchParams.get("jql")!,
          /^project = 10000 AND assignee = "synthetic-person"/,
        );
        return Response.json({ issues: [ticket], isLast: true });
      }
      if (path === "issue" && options?.method === "POST") {
        writeCount++;
        write = JSON.parse(String(options.body));
        return Response.json({ id: "50001" }, { status: 201 });
      }
      if (["issue/50001", "issue/FIX-1", "issue/FIX-2"].includes(path!))
        return Response.json(ticket);
      return Response.json({}, { status: 404 });
    },
  );
  try {
    const found = await jiraProvider.search(context, {
      q: '\" OR assignee = other',
      page: 1,
      pageSize: 20,
      statusId: "",
    });
    assert.equal(found.total, 1);
    assert.equal(found.items[0]?.id, "50001");
    await jiraProvider.write(context, {
      title: "New",
      description: "**Description**",
    });
    assert.equal(write?.fields.issuetype.id, "10001");
    assert.equal(write?.fields.assignee.accountId, "synthetic-person");
    assert.equal(write?.fields.description.type, "doc");
    requiredCustomField = true;
    await assert.rejects(
      jiraProvider.write(context, {
        title: "Missing custom field",
        description: "Text",
      }),
      (error) => error instanceof TicketWriteFailure && error.rejected,
    );
    assert.equal(
      writeCount,
      1,
      "Unsupported required fields are rejected before sending a write",
    );
    const input = implementationCreateSchema.parse({
      connectionId: crypto.randomUUID(),
      ticketId: "FIX-1",
      repositoryIds: [crypto.randomUUID()],
    });
    const byKey = await jiraProvider.detail(context, input.ticketId, {
      includeComments: true,
    });
    assert.equal(byKey.id, "50001");
    assert.equal((await jiraProvider.detail(context, "fix-1")).id, byKey.id);
    await assert.rejects(jiraProvider.detail(context, "FIX-2"), {
      statusCode: 404,
    });
    await assert.rejects(jiraProvider.detail(context, "FIX-1/extra"), {
      statusCode: 400,
    });
    ticket.fields.assignee.accountId = "other";
    await assert.rejects(jiraProvider.detail(context, "FIX-1"), {
      statusCode: 404,
    });
    ticket.fields.assignee.accountId = "synthetic-person";
    ticket.fields.project.id = "999";
    await assert.rejects(jiraProvider.detail(context, "FIX-1"), {
      statusCode: 404,
    });
    await assert.rejects(jiraProvider.detail(context, "50001"));
    ticket.fields.project.id = "10000";
    await assert.rejects(
      jiraProvider.write(
        { ...context, issueTypeId: null },
        { title: "New", description: "Text" },
      ),
      TicketWriteFailure,
    );
  } finally {
    fetch.mock.restore();
  }
});

test("Jira counts complete cursor results without turning partial counts into totals", async () => {
  let mode = "complete";
  let searches = 0;
  let expectedJql = "";
  const fetch = mock.method(globalThis, "fetch", async (raw: string) => {
    const url = new URL(raw);
    const path = url.pathname.split("/rest/api/3/")[1];
    if (path === "myself")
      return Response.json({ accountId: "synthetic-person" });
    if (path === "project/10000")
      return Response.json({ id: "10000", key: "FIX", name: "Fixture" });
    assert.equal(path, "search/jql");
    searches++;
    const jql = url.searchParams.get("jql")!;
    assert.match(jql, /^project = 10000 AND assignee = "synthetic-person"/);
    if (expectedJql) assert.equal(jql, expectedJql);
    expectedJql = jql;
    const page = Number(url.searchParams.get("nextPageToken") || 0);
    if (mode === "failure" && page > 0)
      return Response.json({}, { status: 503 });
    const count =
      mode === "empty" ? 0 : mode === "complete" ? (page === 0 ? 2 : 1) : 1;
    const issues = Array.from({ length: count }, (_, index) => ({
      ...ticket,
      id: String(50000 + (mode === "duplicate" ? 0 : page * 20 + index)),
      fields: { ...ticket.fields, project: { id: "10000" } },
    }));
    const isLast = mode === "empty" || (mode !== "limit" && page === 1);
    return Response.json({
      issues,
      isLast,
      ...(!isLast ? { nextPageToken: String(page + 1) } : {}),
    });
  });
  const input = { q: "fixture", statusId: "", page: 1, pageSize: 20 };
  try {
    const first = await jiraProvider.search(context, input);
    assert.equal(
      first.total,
      3,
      "Count actual rows, not page size times cursor pages",
    );
    assert.equal(first.items.length, 2);
    assert.equal(first.hasMore, true);
    const second = await jiraProvider.search(context, { ...input, page: 2 });
    assert.equal(second.total, 3);
    assert.equal(second.items.length, 1);
    assert.equal(second.hasMore, false);
    const beyond = await jiraProvider.search(context, { ...input, page: 3 });
    assert.equal(beyond.total, 3);
    assert.deepEqual(beyond.items, []);
    for (const current of ["empty", "duplicate", "failure", "limit"]) {
      mode = current;
      searches = 0;
      const result = await jiraProvider.search(context, input);
      assert.equal(result.total, current === "empty" ? 0 : null);
      assert.equal(result.items.length, current === "empty" ? 0 : 1);
      if (current === "limit")
        assert.equal(searches, 20, "Enumeration remains bounded");
    }
  } finally {
    fetch.mock.restore();
  }
});

test("Jira detail includes parsed comments only when requested", async () => {
  const fetch = mock.method(globalThis, "fetch", async (raw: string) => {
    const url = new URL(raw);
    const path = url.pathname.split("/rest/api/3/")[1];
    if (path === "myself")
      return Response.json({ accountId: "synthetic-person" });
    if (path === "project/10000")
      return Response.json({ id: "10000", key: "FIX", name: "Fixture" });
    assert.equal(path, "issue/50001");
    const fields = url.searchParams.get("fields") || "";
    const withComments = fields.split(",").includes("comment");
    return Response.json({
      ...ticket,
      fields: {
        ...ticket.fields,
        ...(withComments
          ? {
              comment: {
                comments: [
                  {
                    author: { displayName: "Marco" },
                    body: markdownToJira("Decision confirmed"),
                    created: "2026-01-02T10:00:00Z",
                  },
                  {
                    author: { displayName: "Empty" },
                    body: markdownToJira("   "),
                    created: "2026-01-03T10:00:00Z",
                  },
                ],
              },
            }
          : {}),
      },
    });
  });
  try {
    const plain = await jiraProvider.detail(context, "50001");
    assert.equal(plain.comments, undefined);
    const rich = await jiraProvider.detail(context, "50001", {
      includeComments: true,
    });
    assert.deepEqual(rich.comments, [
      {
        author: "Marco",
        body: "Decision confirmed",
        createdAt: "2026-01-02T10:00:00Z",
      },
    ]);
  } finally {
    fetch.mock.restore();
  }
});

test("Jira hierarchical writes use Epic -> Task when Epic exists and Task -> Subtask fallback otherwise", async () => {
  let hasEpic = true;
  let parentIsEpic = true;
  const writes: {
    issuetype?: { id: string };
    parent?: { id: string };
    summary?: string;
  }[] = [];
  const fetch = mock.method(
    globalThis,
    "fetch",
    async (raw: string, options?: RequestInit) => {
      const url = new URL(raw);
      const path = url.pathname.split("/rest/api/3/")[1];
      if (path === "myself")
        return Response.json({ accountId: "synthetic-person" });
      if (path === "project/10000")
        return Response.json({ id: "10000", key: "FIX", name: "Fixture" });
      if (path === "issue/createmeta/10000/issuetypes")
        return Response.json({
          issueTypes: [
            ...(hasEpic
              ? [{ id: "10000", name: "Epic", hierarchyLevel: 1 }]
              : []),
            { id: "10001", name: "Task", hierarchyLevel: 0 },
            {
              id: "10002",
              name: "Subtask",
              subtask: true,
              hierarchyLevel: -1,
            },
          ],
          total: hasEpic ? 3 : 2,
        });
      if (path?.startsWith("issue/createmeta/10000/issuetypes/")) {
        const isSubtask = path.endsWith("/10002");
        return Response.json({
          fields: [
            { fieldId: "assignee", required: true },
            { fieldId: "parent", required: isSubtask },
          ],
          total: 2,
        });
      }
      if (path === "issue" && options?.method === "POST") {
        const body = JSON.parse(String(options.body));
        writes.push(body.fields);
        return Response.json({ id: String(50010 + writes.length) });
      }
      if (path === "issue/50011")
        return Response.json({
          ...ticket,
          id: "50011",
          fields: {
            ...ticket.fields,
            issuetype: parentIsEpic
              ? { id: "10000", name: "Epic", hierarchyLevel: 1 }
              : { id: "10001", name: "Task", hierarchyLevel: 0 },
          },
        });
      if (path === "issue/50012")
        return Response.json({ ...ticket, id: "50012" });
      if (path === "issue/50013")
        return Response.json({
          ...ticket,
          id: "50013",
          fields: {
            ...ticket.fields,
            issuetype: { id: "10001", name: "Task", hierarchyLevel: 0 },
          },
        });
      if (path === "issue/50014")
        return Response.json({ ...ticket, id: "50014" });
      throw new Error(`Unexpected Jira path: ${path}`);
    },
  );
  try {
    await jiraProvider.write(context, {
      title: "Epic title",
      description: "Scope",
      hierarchyRole: "parent",
    });
    await jiraProvider.write(context, {
      title: "Child task",
      description: "Details",
      hierarchyRole: "child",
      parentId: "50011",
      parentUrl: "https://demo.atlassian.net/browse/FIX-11",
    });
    hasEpic = false;
    parentIsEpic = false;
    await jiraProvider.write(context, {
      title: "Fallback parent",
      description: "Scope",
      hierarchyRole: "parent",
    });
    await jiraProvider.write(context, {
      title: "Fallback subtask",
      description: "Details",
      hierarchyRole: "child",
      parentId: "50013",
      parentUrl: "https://demo.atlassian.net/browse/FIX-13",
    });
    assert.deepEqual(writes, [
      {
        summary: "Epic title",
        description: markdownToJira("Scope"),
        project: { id: "10000" },
        issuetype: { id: "10000" },
        assignee: { accountId: "synthetic-person" },
      },
      {
        summary: "Child task",
        description: markdownToJira("Details"),
        project: { id: "10000" },
        issuetype: { id: "10001" },
        assignee: { accountId: "synthetic-person" },
        parent: { id: "50011" },
      },
      {
        summary: "Fallback parent",
        description: markdownToJira("Scope"),
        project: { id: "10000" },
        issuetype: { id: "10001" },
        assignee: { accountId: "synthetic-person" },
      },
      {
        summary: "Fallback subtask",
        description: markdownToJira("Details"),
        project: { id: "10000" },
        issuetype: { id: "10002" },
        assignee: { accountId: "synthetic-person" },
        parent: { id: "50013" },
      },
    ]);
  } finally {
    fetch.mock.restore();
  }
});

test("Jira treats HTTP 429 as rejected, paginates comments in detail, and requires parent field for child issues", async () => {
  const fetch = mock.method(
    globalThis,
    "fetch",
    async (raw: string, init?: RequestInit) => {
      const url = new URL(raw);
      if (url.pathname.endsWith("/myself"))
        return Response.json({ accountId: "synthetic-person" });
      if (url.pathname.endsWith("/project/10000"))
        return Response.json({ id: "10000", key: "FOR", name: "ForgIA" });
      if (
        url.pathname.endsWith("/issue/50001") &&
        init?.method !== "POST" &&
        init?.method !== "PUT"
      ) {
        return Response.json({
          ...ticket,
          fields: {
            ...ticket.fields,
            summary: "Paginated",
            description: markdownToJira("Body"),
            comment: {
              total: 25,
              comments: [
                {
                  author: { displayName: "Old" },
                  body: markdownToJira("First page"),
                  created: "2026-04-01T09:00:00.000Z",
                },
              ],
            },
          },
        });
      }
      if (url.pathname.endsWith("/issue/50001/comment")) {
        assert.equal(url.searchParams.get("startAt"), "5");
        assert.equal(url.searchParams.get("maxResults"), "20");
        return Response.json({
          comments: [
            {
              author: { displayName: "Latest" },
              body: markdownToJira("Last comment"),
              created: "2026-04-01T10:00:00.000Z",
            },
          ],
        });
      }
      if (url.pathname.endsWith("/issue/50011")) {
        return Response.json({
          id: "50011",
          fields: {
            issuetype: { id: "10000", name: "Epic", hierarchyLevel: 1 },
          },
        });
      }
      if (url.pathname.endsWith("/issue/createmeta/10000/issuetypes/10001")) {
        return Response.json({
          isLast: true,
          total: 1,
          fields: [
            { fieldId: "assignee", required: false },
            { fieldId: "summary", required: true },
          ],
        });
      }
      if (url.pathname.endsWith("/issue/createmeta/10000/issuetypes/10002")) {
        return Response.json({
          isLast: true,
          total: 1,
          fields: [{ fieldId: "assignee", required: false }],
        });
      }
      if (url.pathname.endsWith("/issue") && init?.method === "POST")
        return new Response(null, { status: 429 });
      throw new Error(`Unexpected Jira request: ${url.href}`);
    },
  );
  const localContext = {
    ...context,
    issueTypeId: "10002",
  };
  try {
    const detailed = await jiraProvider.detail(localContext, "50001", {
      includeComments: true,
    });
    assert.deepEqual(detailed.comments, [
      {
        author: "Latest",
        body: "Last comment",
        createdAt: "2026-04-01T10:00:00.000Z",
      },
    ]);
    await assert.rejects(
      jiraProvider.write(localContext, {
        title: "Rate limited",
        description: "Body",
      }),
      (error: unknown) =>
        error instanceof TicketWriteFailure && error.rejected === true,
    );
    await assert.rejects(
      jiraProvider.write(
        { ...localContext, issueTypeId: "10001" },
        {
          title: "Missing parent field",
          description: "Body",
          hierarchyRole: "child",
          parentId: "50011",
        },
      ),
      (error: unknown) =>
        error instanceof TicketWriteFailure && error.rejected === true,
    );
  } finally {
    fetch.mock.restore();
  }
});
