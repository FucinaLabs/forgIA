// Synthetic Atlassian OAuth and Jira REST service. No real accounts or endpoints.
import { appendFileSync } from "node:fs";
const cloudId = "2a73508c-c986-49a7-8fa4-d002322ffec2";
const site = "https://forgia-fixture.atlassian.net";
const tickets = new Map();
let sequence = 60000;
const doc = (value) => ({
  type: "doc",
  version: 1,
  content: [{ type: "paragraph", content: [{ type: "text", text: value }] }],
});
for (let i = 1; i <= 23; i++)
  tickets.set(String(50000 + i), {
    id: String(50000 + i),
    key: `FIX-${i}`,
    fields: {
      summary: `Jira fixture ${i}`,
      project: { id: "10000" },
      assignee: { accountId: "fixture-jira-admin" },
      status: { id: "1", name: "Open" },
      priority: { name: "Normal" },
      updated: "2026-01-01T00:00:00.000Z",
      description: doc("Jira fixture description"),
    },
  });

export async function jiraFixture(req, res, url) {
  if (!url.pathname.startsWith("/jira-fixture/")) return false;
  res.setHeader("content-type", "application/json");
  const json = (value, status = 200) => {
    res.writeHead(status);
    res.end(JSON.stringify(value));
    return true;
  };
  const path = url.pathname.replace("/jira-fixture/", "");
  if (path === "auth.atlassian.com/oauth/token") {
    let raw = "";
    for await (const chunk of req) raw += chunk.toString();
    const body = JSON.parse(raw);
    if (
      body.client_id !== "jira-fixture-client" ||
      body.client_secret !== "jira-fixture-secret"
    )
      return json({}, 401);
    if (
      body.grant_type === "refresh_token" &&
      body.refresh_token === "jira-refresh-admin"
    )
      return json({
        access_token: "jira-access-admin",
        refresh_token: "jira-refresh-admin-rotated",
        expires_in: 3600,
      });
    if (
      body.grant_type !== "authorization_code" ||
      !["jira-admin", "jira-wrong-site"].includes(body.code)
    )
      return json({ error: "fixture-secret-error" }, 400);
    return json({
      access_token:
        body.code === "jira-admin" ? "jira-access-admin" : "jira-wrong-site",
      refresh_token: "jira-refresh-admin",
      expires_in: 3600,
    });
  }
  if (path === "api.atlassian.com/oauth/token/accessible-resources")
    return json([
      {
        id: cloudId,
        url:
          req.headers.authorization === "Bearer jira-wrong-site"
            ? "https://other.atlassian.net"
            : site,
        scopes: ["read:jira-work", "write:jira-work", "read:jira-user"],
      },
    ]);
  if (req.headers.authorization !== "Bearer jira-access-admin")
    return json({}, 401);
  const api = path.replace(
    `api.atlassian.com/ex/jira/${cloudId}/rest/api/3/`,
    "",
  );
  if (api === "myself") return json({ accountId: "fixture-jira-admin" });
  if (api === "project/search")
    return json({
      values: [{ id: "10000", key: "FIX", name: "Jira fixture" }],
      total: 1,
      isLast: true,
    });
  if (api === "project/10000")
    return json({ id: "10000", key: "FIX", name: "Jira fixture" });
  if (api === "project/10000/statuses")
    return json([
      {
        statuses: [
          { id: "1", name: "Open" },
          { id: "2", name: "Closed" },
        ],
      },
    ]);
  if (api === "issue/createmeta/10000/issuetypes")
    return json({
      issueTypes: [
        { id: "10001", name: "Task", subtask: false },
        { id: "10002", name: "Bug", subtask: false },
        { id: "10003", name: "Subtask", subtask: true },
      ],
      total: 3,
    });
  if (
    api === "issue/createmeta/10000/issuetypes/10001" ||
    api === "issue/createmeta/10000/issuetypes/10002" ||
    api === "issue/createmeta/10000/issuetypes/10003"
  )
    return json({
      fields: [
        "summary",
        "description",
        "assignee",
        "issuetype",
        "project",
        ...(api.endsWith("/10003") ? ["parent"] : []),
      ].map((fieldId) => ({
        fieldId,
        required: fieldId !== "description",
        hasDefaultValue: false,
      })),
      total: api.endsWith("/10003") ? 6 : 5,
    });
  if (api === "search/jql") {
    const jql = url.searchParams.get("jql") || "";
    if (!jql.startsWith('project = 10000 AND assignee = "fixture-jira-admin"'))
      return json({}, 400);
    let items = [...tickets.values()];
    const query = /summary ~ "([^"]+)"/.exec(jql)?.[1];
    if (query && query !== "scopebad")
      items = items.filter((item) => item.fields.summary.includes(query));
    if (jql.includes('status = "2"')) items = [];
    const offset = Number(url.searchParams.get("nextPageToken") || 0),
      max = Number(url.searchParams.get("maxResults") || 20);
    if (jql.includes("scopebad"))
      items = [
        { ...items[0], fields: { ...items[0].fields, project: { id: "999" } } },
      ];
    const isLast = offset + max >= items.length;
    return json({
      issues: items.slice(offset, offset + max),
      isLast,
      ...(!isLast ? { nextPageToken: String(offset + max) } : {}),
    });
  }
  if (
    (api === "issue" && req.method === "POST") ||
    (api.startsWith("issue/") && req.method === "PUT")
  ) {
    let raw = "";
    for await (const chunk of req) raw += chunk.toString();
    const body = JSON.parse(raw);
    if (
      req.method === "POST" &&
      (body.fields.project?.id !== "10000" ||
        (body.fields.parent
          ? body.fields.issuetype?.id !== "10003" ||
            !tickets.has(body.fields.parent.id)
          : body.fields.issuetype?.id !== "10001") ||
        body.fields.assignee?.accountId !== "fixture-jira-admin")
    )
      return json({}, 400);
    const ticketId =
      req.method === "POST" ? String(++sequence) : api.split("/")[1];
    const current = tickets.get(ticketId) ?? {
      id: ticketId,
      key: `FIX-${ticketId}`,
      fields: {
        project: { id: "10000" },
        assignee: { accountId: "fixture-jira-admin" },
        status: { id: "1", name: "Open" },
      },
    };
    current.fields = {
      ...current.fields,
      ...body.fields,
      ...(body.fields.issuetype
        ? {
            issuetype: {
              ...body.fields.issuetype,
              name: body.fields.parent ? "Subtask" : "Task",
              subtask: !!body.fields.parent,
            },
          }
        : {}),
      updated: new Date().toISOString(),
    };
    tickets.set(ticketId, current);
    appendFileSync(
      "/tmp/interview-writes",
      JSON.stringify({
        provider: "jira",
        id: ticketId,
        title: current.fields.summary,
        description: JSON.stringify(current.fields.description),
        parent: current.fields.parent?.id,
      }) + "\n",
    );
    if (req.method === "PUT") {
      res.writeHead(204);
      res.end();
      return true;
    }
    return json({ id: ticketId }, 201);
  }
  if (api === "issue/FIX-1") return json(tickets.get("50001"));
  if (/^issue\/\d+$/.test(api))
    return tickets.has(api.split("/")[1])
      ? json(tickets.get(api.split("/")[1]))
      : json({}, 404);
  return json({}, 404);
}
