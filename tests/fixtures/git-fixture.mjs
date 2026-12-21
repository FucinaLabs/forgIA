// Temporary Git HTTPS fixture. All content, credentials and certificates are test-only.
import https from "node:https";
import { jiraFixture } from "./jira-fixture.mjs";
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { execFileSync, spawn } from "node:child_process";
const authorization =
  "Bearer " + readFileSync("/git-test/pi-runtime-token", "utf8");
const aiLogins = new Map();
let waitingForRotation;
async function pairRotations() {
  if (waitingForRotation) {
    waitingForRotation();
    waitingForRotation = undefined;
    return;
  }
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waitingForRotation = undefined;
      reject(new Error("missing second rotation"));
    }, 5000);
    waitingForRotation = () => {
      clearTimeout(timer);
      resolve();
    };
  });
}
const root = "/tmp/git-fixtures",
  work = "/tmp/git-work";
mkdirSync(root, { recursive: true });
mkdirSync(work, { recursive: true });
const git = (args, cwd = work) =>
  execFileSync("git", args, { cwd, stdio: "ignore" });
git(["init", "-b", "main"]);
git(["config", "user.name", "Fixture"]);
git(["config", "user.email", "fixture@example.test"]);
writeFileSync(work + "/README.md", "Fixture only\n");
writeFileSync(work + "/.gitattributes", "README.md export-ignore\n");
writeFileSync(
  work + "/.forgiaignore",
  "# Test-only repository policy\nfixture-sensitive/\n",
);
git(["add", "README.md", ".gitattributes", ".forgiaignore"]);
git(["commit", "-m", "Fixture"]);
git(["branch", "develop"]);
for (const name of [
  "public",
  "private",
  "preparation",
  "delivery-a",
  "delivery-b",
  "migrated",
  "slow",
  "clone-fails",
  "interview-api",
  "interview-browser",
  "jira-interview",
  "push-drops",
  "new-destination",
])
  git(["clone", "--bare", work, `${root}/${name}.git`]);
for (const name of ["push-drops", "delivery-a", "delivery-b"])
  git(["config", "http.receivepack", "true"], `${root}/${name}.git`);
git(["init", "--bare", `${root}/empty.git`]);
// A later revision is published explicitly by the isolated synchronization test.
writeFileSync(work + "/README.md", "Updated fixture content\n");
git(["add", "README.md"]);
git(["commit", "-m", "Second fixture revision"]);
const interviewTickets = new Map();
let interviewTicketSequence = 100;
let dropBeforeWrite = true;
const receipt = (record) =>
  appendFileSync("/tmp/interview-writes", JSON.stringify(record) + "\n");
https
  .createServer(
    {
      key: readFileSync("/git-test/key.pem"),
      cert: readFileSync("/git-test/ca.pem"),
    },
    async (req, res) => {
      const url = new URL(req.url, "https://git-fixture:9443");
      if (await jiraFixture(req, res, url)) return;
      if (url.pathname === "/metrics") {
        const fixture = "/git-test/live-metrics.json";
        if (req.headers.authorization !== authorization) res.writeHead(401);
        else if (!existsSync(fixture)) res.writeHead(503);
        else return res.end(readFileSync(fixture));
        return res.end("{}");
      }
      if (url.pathname === "/auth") {
        res.setHeader("content-type", "application/json");
        if (
          req.method !== "POST" ||
          req.headers.authorization !== authorization
        ) {
          res.writeHead(401);
          res.end("{}");
          return;
        }
        let raw = "";
        for await (const chunk of req) raw += chunk.toString();
        const input = JSON.parse(raw);
        if (
          input.action === "models" &&
          input.provider === "openai-compatible"
        ) {
          if (input.apiKey?.startsWith("fixture-parallel-"))
            await pairRotations();
          const models =
            input.apiKey === "fixture-implementation"
              ? [
                  { id: "fixture-main", name: "Main fixture" },
                  { id: "fixture-coder", name: "Coder fixture" },
                ]
              : input.apiKey === "fixture-new-catalog"
                ? [{ id: "different", name: "Different" }]
                : [];
          res.end(JSON.stringify({ models }));
          return;
        }
        if (
          input.action === "models" &&
          ["openai", "google", "opencode"].includes(input.provider)
        ) {
          const models =
            input.apiKey === "fixture-key-" + input.provider
              ? ["small", "large"].map((size) => ({
                  id: input.provider + "-" + size,
                  name: "Fixture " + size,
                }))
              : [];
          res.end(JSON.stringify({ models }));
          return;
        }
        if (input.action === "start") {
          const id = randomUUID();
          const login = {
            id,
            state: "pending",
            url: "https://login.example.test/" + input.provider,
          };
          if (input.provider === "github-copilot") login.code = "TEST-CODE";
          if (input.provider === "anthropic")
            login.prompt = {
              type: "select",
              id: randomUUID(),
              message: "Fixture account",
              options: [
                { id: "work", label: "Work" },
                { id: "deny", label: "Refuse" },
              ],
            };
          aiLogins.set(id, login);
          res.end(JSON.stringify(login));
          return;
        }
        if (input.action === "resolve") {
          res.end(
            JSON.stringify({
              credential: {
                ...input.credential,
                access: "fixture-only-key",
                expires: Date.now() + 3600000,
              },
            }),
          );
          return;
        }
        if (input.action === "cancel") {
          aiLogins.delete(input.id);
          res.end('{"ok":true}');
          return;
        }
        if (!aiLogins.has(input.id)) {
          res.writeHead(404);
          res.end("{}");
          return;
        }
        const login = aiLogins.get(input.id);
        if (login.prompt) {
          if (input.action === "poll") return res.end(JSON.stringify(login));
          const prompt = login.prompt;
          if (
            input.action !== "answer" ||
            input.step !== prompt.id ||
            (prompt.options &&
              !prompt.options.some((o) => o.id === input.answer))
          ) {
            res.writeHead(409);
            return res.end("{}");
          }
          if (prompt.type === "select" && input.answer === "work") {
            login.prompt = {
              id: randomUUID(),
              type: "secret",
              message: "Fixture PIN",
            };
            return res.end(JSON.stringify(login));
          }
          if (prompt.type === "secret" && input.answer === "fixture-pin") {
            login.prompt = {
              id: randomUUID(),
              type: "manual_code",
              message: "Fixture authorization",
            };
            return res.end(JSON.stringify(login));
          }
          if (prompt.type !== "manual_code" || input.answer !== "fixture-grant")
            return res.end(JSON.stringify({ id: input.id, state: "failed" }));
          delete login.prompt;
        }
        res.end(
          JSON.stringify({
            id: input.id,
            state: "complete",
            credential: {
              type: "oauth",
              access: "fixture-only-key",
              refresh: "fixture-refresh-secret",
              expires: Date.now() + 3600000,
            },
            models: [
              { id: "fixture-not-a-model", name: "Fixture model" },
              { id: "fixture-alternative", name: "Alternative model" },
            ],
          }),
        );
        return;
      }
      if (url.pathname.startsWith("/stream/")) {
        if (
          req.method !== "GET" ||
          req.headers.authorization !== authorization
        ) {
          res.writeHead(401);
          res.end("{}");
          return;
        }
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-store",
        });
        res.write(
          'data: {"type":"stage","stage":"thinking"}\n\ndata: {"type":"tool","tool":"read","detail":"README.md"}\n\ndata: {"type":"text","delta":"Domanda in streaming…"}\n\ndata: {"type":"done"}\n\n',
        );
        res.end();
        return;
      }
      if (url.pathname.startsWith("/release/")) {
        res.setHeader("content-type", "application/json");
        res.end('{"ok":true}');
        return;
      }
      // Transport fixture for the web adapter; the separate Pi test runs the real SDK.
      if (url.pathname === "/interview-turn") {
        res.setHeader("content-type", "application/json");
        if (
          req.method !== "POST" ||
          req.headers.authorization !== authorization
        ) {
          res.writeHead(401);
          res.end("{}");
          return;
        }
        let body = "";
        for await (const chunk of req) body += chunk.toString();
        const input = JSON.parse(body);
        const expectedRule =
          input.topic === "__snapshot_exclusions__"
            ? "/frozen-policy/"
            : input.topic === "__next_exclusions__"
              ? "/next-policy/"
              : null;
        if (
          expectedRule &&
          !input.repositories.every((repo) =>
            repo.rules?.includes(expectedRule),
          )
        ) {
          res.writeHead(400);
          res.end('{"error":"fixture-exclusion-policy-mismatch"}');
          return;
        }
        if (
          input.apiKey !== "fixture-only-key" &&
          input.credential?.access !== "fixture-only-key"
        ) {
          res.writeHead(400);
          res.end("{}");
          return;
        }
        if (input.topic === "__runtime_error__") {
          res.writeHead(503);
          res.end('{"error":"fixture-key-must-not-leak"}');
          return;
        }
        if (input.topic === "__runtime_slow__")
          await new Promise((resolve) => setTimeout(resolve, 650));
        const organizationKnowledgeInherited =
          input.organizationKnowledge?.some(
            (item) => item.content === "Organization knowledge fixture marker",
          );
        res.end(
          JSON.stringify({
            executionId: "00000000-0000-4000-8000-000000000123",
            usage: { input: 100, output: 20, cacheRead: 30, cacheWrite: 10 },
            reply:
              input.forceProposal ||
              input.history?.length ||
              input.topic.includes("__clear__")
                ? {
                    kind: "proposal",
                    title: input.history?.some(
                      (item) => item.answer === "Additional browser detail",
                    )
                      ? "Updated fixture proposal"
                      : "Fixture proposal",
                    description: "Verified fixture description",
                    criteria: ["Fixture acceptance criterion"],
                  }
                : {
                    kind: "question",
                    question: organizationKnowledgeInherited
                      ? "Organization knowledge inherited."
                      : "Quale comportamento è richiesto?",
                  },
            skillVersion: "f".repeat(64),
            consulted: input.repositories.map((repo) => ({
              repositoryId: repo.id,
              commit: repo.commit,
            })),
          }),
        );
        return;
      }
      const link = /\/github\/interviews\/.*\/issues\/(\d+)\/sub_issues$/.exec(
        url.pathname,
      );
      if (
        link &&
        req.method === "POST" &&
        req.headers.authorization === "Bearer fixture-github-admin"
      ) {
        let body = "";
        for await (const chunk of req) body += chunk;
        const child = [...interviewTickets.values()].find(
          (item) => item.nodeId === JSON.parse(body).sub_issue_id,
        );
        if (!child || !interviewTickets.has("github:51:" + link[1]))
          return res.writeHead(422).end("{}");
        child.parent = Number(link[1]);
        receipt({ provider: "github", link: child.id, parent: child.parent });
        return res.end("{}");
      }
      // Synthetic write-capable APIs, isolated from the read-only provider fixtures.
      if (
        url.pathname.includes("/interviews/") &&
        /\/issues(?:\/\d+)?(?:\.json)?$/.test(url.pathname) &&
        (req.method !== "GET" || /\/issues\/\d+(?:\.json)?$/.test(url.pathname))
      ) {
        const provider = url.pathname.split("/")[1];
        const key =
          provider === "redmine"
            ? req.headers["x-redmine-api-key"]
            : provider === "gitlab"
              ? req.headers["private-token"]
              : (req.headers.authorization || "").replace(/^Bearer /, "");
        if (
          ![`fixture-${provider}-admin`, `fixture-${provider}-member`].includes(
            key,
          )
        ) {
          res.writeHead(401);
          res.end("{}");
          return;
        }
        const userId =
          provider === "redmine"
            ? key.endsWith("admin")
              ? 11
              : 22
            : provider === "gitlab"
              ? key.endsWith("admin")
                ? 31
                : 42
              : key.endsWith("admin")
                ? 51
                : 62;
        const match = /\/issues\/(\d+)(?:\.json)?$/.exec(url.pathname);
        const ticketId = match ? Number(match[1]) : null;
        const mapKey = (id) => `${provider}:${userId}:${id}`;
        const render = (value) =>
          provider === "redmine"
            ? {
                issue: {
                  id: value.id,
                  subject: value.title,
                  ...(value.parent ? { parent: { id: value.parent } } : {}),
                  description: value.description,
                  project: { id: 7, name: "Fixture" },
                  status: { id: 1, name: "New" },
                  priority: { id: 2, name: "Normal" },
                  assigned_to: { id: userId, name: "Fixture" },
                  updated_on: value.updatedAt,
                },
              }
            : provider === "gitlab"
              ? {
                  iid: value.id,
                  lock_version: value.version || 0,
                  project_id: 71,
                  title: value.title,
                  description: value.description,
                  state: "opened",
                  assignees: [{ id: userId }],
                  updated_at: value.updatedAt,
                }
              : {
                  number: value.id,
                  id: value.nodeId,
                  title: value.title,
                  body: value.description,
                  state: "open",
                  assignees: [{ id: userId }],
                  updated_at: value.updatedAt,
                  repository_url: `https://git-fixture:9443/github/interviews/api/v3/repos/fixture/github-repo`,
                };
        res.setHeader("content-type", "application/json");
        if (req.method === "GET" && ticketId) {
          const value =
            interviewTickets.get(mapKey(ticketId)) ||
            (ticketId === 1
              ? {
                  id: 1,
                  title: "Existing fixture ticket",
                  description: "Original fixture description",
                  updatedAt: "2026-01-01T10:00:00Z",
                }
              : null);
          if (!value) {
            res.writeHead(404);
            res.end("{}");
            return;
          }
          res.end(JSON.stringify(render(value)));
          return;
        }
        if (
          (!ticketId && req.method !== "POST") ||
          (ticketId && req.method !== (provider === "github" ? "PATCH" : "PUT"))
        ) {
          res.writeHead(405);
          res.end("{}");
          return;
        }
        let raw = "";
        for await (const chunk of req) raw += chunk.toString();
        const body = JSON.parse(raw),
          payload = provider === "redmine" ? body.issue : body;
        const title = payload.subject || payload.title;
        if (title === "__not_applied__" && dropBeforeWrite) {
          dropBeforeWrite = false;
          receipt({ provider, lost: true, title });
          return res.destroy();
        }
        if (title === "__write_reject__") {
          res.writeHead(422);
          res.end('{"error":"fixture-write-secret"}');
          return;
        }
        if (!ticketId) {
          const assigned =
            provider === "redmine"
              ? String(payload.assigned_to_id) === String(userId) &&
                String(payload.project_id) === "7"
              : provider === "gitlab"
                ? payload.assignee_ids?.includes(userId)
                : payload.assignees?.includes(
                    userId === 51 ? "fixture-admin" : "fixture_member",
                  );
          if (!assigned) {
            res.writeHead(422);
            res.end("{}");
            return;
          }
        }
        if (
          provider === "gitlab" &&
          ticketId &&
          payload.lock_version !==
            (interviewTickets.get(mapKey(ticketId))?.version || 0)
        ) {
          res.writeHead(409);
          res.end("{}");
          return;
        }
        const id = ticketId || interviewTicketSequence++;
        const value = {
          id,
          nodeId: provider === "github" ? 800000 + id : undefined,
          parent: payload.parent_issue_id,
          version: (interviewTickets.get(mapKey(id))?.version || 0) + 1,
          title,
          description: payload.description || payload.body || "",
          updatedAt: new Date().toISOString(),
        };
        interviewTickets.set(mapKey(id), value);
        receipt({ provider, ...value });
        if (
          title === "__write_unknown__" ||
          value.description.includes("__lost_receipt__")
        ) {
          res.destroy();
          return;
        }
        if (title === "__write_slow__")
          await new Promise((resolve) => setTimeout(resolve, 650));
        if (provider === "redmine" && ticketId) {
          res.writeHead(204);
          res.end();
          return;
        }
        res.writeHead(ticketId ? 200 : 201);
        res.end(JSON.stringify(render(value)));
        return;
      }
      if (url.pathname.startsWith("/github/")) {
        res.setHeader("content-type", "application/json");
        const key = (req.headers.authorization || "").replace(/^Bearer /, "");
        const rootPath = url.pathname.split("/api/v3/")[0] + "/";
        const path = url.pathname.split("/api/v3/")[1];
        const api = `https://git-fixture:9443${rootPath}api/v3/`;
        if (
          req.method !== "GET" ||
          req.headers["private-token"] ||
          req.headers["x-redmine-api-key"] ||
          url.searchParams.has("access_token") ||
          req.headers["x-github-api-version"] !== "2022-11-28" ||
          !req.headers["user-agent"]
        ) {
          res.writeHead(400);
          res.end("{}");
          return;
        }
        if (url.pathname.includes("/redirect/")) {
          res.writeHead(302, {
            location: "https://untrusted.example.test/github-secret",
          });
          res.end("{}");
          return;
        }
        if (
          !["fixture-github-admin", "fixture-github-member"].includes(key) ||
          url.pathname.includes("/rate-limit/")
        ) {
          res.writeHead(403);
          res.end('{"message":"fixture-github-secret"}');
          return;
        }
        const userId = key === "fixture-github-admin" ? 51 : 62;
        const login =
          key === "fixture-github-admin" ? "fixture-admin" : "fixture_member";
        const repo = {
          id: 81,
          full_name: "fixture/github-repo",
          has_issues: !url.pathname.includes("/disabled/"),
        };
        const page = Number(url.searchParams.get("page") || 1),
          size = Number(url.searchParams.get("per_page") || 20);
        const allRepos = [
          repo,
          ...Array.from({ length: 21 }, (_, i) => ({
            ...repo,
            id: 82 + i,
            full_name: `other/github-${i}`,
          })),
        ];
        const repoPage = (items) => items.slice((page - 1) * size, page * size);
        if (path === "user") {
          res.end(JSON.stringify({ id: userId, login, token: key }));
          return;
        }
        if (path === "user/repos") {
          if (page * size < allRepos.length)
            res.setHeader(
              "link",
              '<https://untrusted.example.test/next>; rel="next"',
            );
          res.end(JSON.stringify(repoPage(allRepos)));
          return;
        }
        if (path === "search/repositories") {
          const match = /^(?:"([^"\\]*)" )?in:name fork:true$/.exec(
            url.searchParams.get("q") || "",
          );
          if (!match) {
            res.writeHead(400);
            res.end("{}");
            return;
          }
          const filtered = allRepos.filter((item) =>
            item.full_name.includes(match[1] || ""),
          );
          res.end(
            JSON.stringify({
              items: repoPage(filtered),
              total_count: filtered.length,
              incomplete_results: false,
            }),
          );
          return;
        }
        if (path?.toLowerCase() === "repos/fixture/github-repo") {
          res.end(JSON.stringify(repo));
          return;
        }
        if (path === "search/issues") {
          const match = new RegExp(
            `^repo:fixture/github-repo assignee:${login} is:issue(?: is:(open|closed))?(?: "([^"\\\\]*)")? in:title$`,
          ).exec(url.searchParams.get("q") || "");
          if (!match || url.searchParams.get("sort") !== "updated") {
            res.writeHead(400);
            res.end("{}");
            return;
          }
          const all = Array.from({ length: 23 }, (_, i) => ({
            id: 8000 + i,
            number: i + 1,
            title: `GitHub issue ${i + 1}`,
            state: i < 20 ? "open" : "closed",
            assignees: [{ id: userId }, { id: 99 }],
            repository_url: api + "repos/fixture/github-repo",
            updated_at: "2026-01-01T10:00:00Z",
            body: "GitHub fixture description",
            html_url: "https://untrusted.example.test/ignored",
          }));
          const filtered = all.filter(
            (item) =>
              item.title.includes(match[2] || "") &&
              (!match[1] || item.state === match[1]),
          );
          let items = repoPage(filtered);
          if (url.pathname.includes("/wrong-project/"))
            items = items.map((item) => ({
              ...item,
              repository_url: api + "repos/other/repo",
            }));
          if (url.pathname.includes("/wrong-user/"))
            items = items.map((item) => ({ ...item, assignees: [{ id: 99 }] }));
          if (url.pathname.includes("/pr-response/"))
            items = items.map((item) => ({
              ...item,
              pull_request: { url: api + "pulls/1" },
            }));
          res.end(
            JSON.stringify({
              items,
              total_count: url.pathname.includes("/too-many/")
                ? 1001
                : filtered.length,
              incomplete_results: url.pathname.includes("/incomplete/"),
            }),
          );
          return;
        }
        res.writeHead(404);
        res.end("{}");
        return;
      }
      if (url.pathname.startsWith("/gitlab/")) {
        res.setHeader("content-type", "application/json");
        const key = req.headers["private-token"];
        if (
          req.method !== "GET" ||
          url.searchParams.has("private_token") ||
          req.headers["x-redmine-api-key"]
        ) {
          res.writeHead(400);
          res.end("{}");
          return;
        }
        if (url.pathname.includes("/redirect/")) {
          res.writeHead(302, { location: "https://example.test/secret" });
          res.end("{}");
          return;
        }
        if (!["fixture-gitlab-admin", "fixture-gitlab-member"].includes(key)) {
          res.writeHead(401);
          res.end('{"error":"fixture-gitlab-secret"}');
          return;
        }
        const userId = key === "fixture-gitlab-admin" ? 31 : 42;
        const path = url.pathname.split("/api/v4/")[1];
        const project = {
          id: 71,
          name_with_namespace: "Fixture / GitLab",
          path_with_namespace: "fixture/gitlab",
          issues_enabled: true,
        };
        const page = Number(url.searchParams.get("page") || 1),
          size = Number(url.searchParams.get("per_page") || 20);
        function sendPage(items) {
          const start = (page - 1) * size;
          if (!url.pathname.includes("/no-total/"))
            res.setHeader("x-total", String(items.length));
          res.setHeader(
            "x-next-page",
            start + size < items.length ? String(page + 1) : "",
          );
          res.end(JSON.stringify(items.slice(start, start + size)));
        }
        if (path === "user") {
          res.end(JSON.stringify({ id: userId, private_token: key }));
          return;
        }
        if (path === "projects") {
          const q = url.searchParams.get("search")?.toLowerCase() || "";
          const all = [
            project,
            ...Array.from({ length: 21 }, (_, i) => ({
              ...project,
              id: 72 + i,
              name_with_namespace: `Other / GitLab ${i}`,
              path_with_namespace: `other/gitlab-${i}`,
            })),
          ];
          sendPage(
            all.filter((item) =>
              item.name_with_namespace.toLowerCase().includes(q),
            ),
          );
          return;
        }
        if (path === "projects/71") {
          res.end(JSON.stringify(project));
          return;
        }
        if (
          path === "projects/71/issues" ||
          /^projects\/71\/issues\/\d+$/.test(path || "")
        ) {
          const all = Array.from({ length: 23 }, (_, i) => ({
            id: 9000 + i,
            iid: i + 1,
            project_id: 71,
            title: `GitLab issue ${i + 1}`,
            state: i < 20 ? "opened" : "closed",
            assignees: [{ id: userId }, { id: 99 }],
            description: "GitLab fixture description",
            updated_at: "2026-01-01T10:00:00Z",
            web_url: "https://untrusted.example.test/ignored",
          }));
          if (path === "projects/71/issues") {
            if (
              url.searchParams.get("assignee_id") !== String(userId) ||
              url.searchParams.get("scope") !== "all" ||
              !["opened", "closed", "all"].includes(
                url.searchParams.get("state"),
              )
            ) {
              res.writeHead(400);
              res.end("{}");
              return;
            }
            const q = url.searchParams.get("search") || "";
            let filtered = all.filter(
              (item) =>
                item.title.includes(q) &&
                (url.searchParams.get("state") === "all" ||
                  item.state === url.searchParams.get("state")),
            );
            if (url.pathname.includes("/wrong-project/"))
              filtered = filtered.map((item) => ({ ...item, project_id: 99 }));
            if (url.pathname.includes("/wrong-user/"))
              filtered = filtered.map((item) => ({
                ...item,
                assignees: [{ id: 99 }],
              }));
            sendPage(filtered);
            return;
          }
          const iid = Number(path.split("/").at(-1));
          const value = all.find((item) => item.iid === iid);
          if (!value) {
            res.writeHead(404);
            res.end("{}");
            return;
          }
          res.end(
            JSON.stringify({
              ...value,
              assignees: iid === 22 ? [{ id: 99 }] : value.assignees,
            }),
          );
          return;
        }
        res.writeHead(404);
        res.end("{}");
        return;
      }
      if (url.pathname.startsWith("/redmine/")) {
        res.setHeader("content-type", "application/json");
        const key = req.headers["x-redmine-api-key"];
        if (
          !["fixture-redmine-admin", "fixture-redmine-member"].includes(key)
        ) {
          res.writeHead(401);
          res.end('{"error":"fixture-redmine-secret"}');
          return;
        }
        const userId = key === "fixture-redmine-admin" ? 11 : 22;
        if (url.pathname.endsWith("/users/current.json")) {
          res.end(JSON.stringify({ user: { id: userId, api_key: key } }));
          return;
        }
        if (
          url.pathname.endsWith("/projects/fixture.json") ||
          url.pathname.endsWith("/projects/7.json")
        ) {
          res.end(JSON.stringify({ project: { id: 7, name: "Fixture" } }));
          return;
        }
        if (
          url.pathname.endsWith("/issues.json") &&
          url.searchParams.has("subject") &&
          !url.searchParams.get("subject")
        ) {
          res.writeHead(422, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({ errors: ["Subject filter cannot be empty"] }),
          );
          return;
        }
        if (url.pathname.endsWith("/projects.json")) {
          const all = [
            ...(userId === 11
              ? Array.from({ length: 21 }, (_, index) => ({
                  id: index + 8,
                  name: `Other ${index}`,
                  identifier: `other-${index}`,
                }))
              : []),
            { id: 7, name: "Fixture", identifier: "fixture" },
          ];
          const q = url.searchParams.get("name")?.slice(1) || "";
          const visible = all.filter((project) =>
            project.name.toLowerCase().includes(q.toLowerCase()),
          );
          res.end(
            JSON.stringify({
              projects: visible.slice(
                Number(url.searchParams.get("offset")),
                Number(url.searchParams.get("offset")) +
                  Number(url.searchParams.get("limit")),
              ),
              total_count: visible.length,
            }),
          );
          return;
        }
        if (url.pathname.endsWith("/issue_statuses.json")) {
          res.end(
            JSON.stringify({
              issue_statuses: [
                { id: 1, name: "New" },
                { id: 2, name: "In progress" },
                { id: 3, name: "Unused status" },
              ],
            }),
          );
          return;
        }
        if (url.pathname.endsWith("/issues.json")) {
          if (
            url.searchParams.get("project_id") !== "7" ||
            url.searchParams.get("assigned_to_id") !== String(userId) ||
            url.searchParams.get("subproject_id") !== "!*" ||
            !["*", "1", "2", "3"].includes(url.searchParams.get("status_id"))
          ) {
            res.writeHead(422);
            res.end("{}");
            return;
          }
          if (url.searchParams.get("subject") === "~__slow__")
            await new Promise((resolve) => setTimeout(resolve, 650));
          const all = Array.from({ length: 23 }, (_, index) => ({
            id: index + 1,
            subject: `Fixture ticket ${index + 1}`,
            project: { id: 7, name: "Fixture" },
            status:
              index < 20
                ? { id: 1, name: "New" }
                : { id: 2, name: "In progress" },
            priority: { id: 2, name: "Normal" },
            assigned_to: { id: userId, name: "Fixture" },
            updated_on: "2026-01-01T10:00:00Z",
            description: "Fixture description",
          }));
          const q = url.searchParams.get("subject")?.slice(1) || "";
          const filtered = all.filter(
            (item) =>
              item.subject.includes(q) &&
              (url.searchParams.get("status_id") === "*" ||
                String(item.status.id) === url.searchParams.get("status_id")),
          );
          res.end(
            JSON.stringify({
              issues: filtered.slice(
                Number(url.searchParams.get("offset")),
                Number(url.searchParams.get("offset")) +
                  Number(url.searchParams.get("limit")),
              ),
              total_count: filtered.length,
            }),
          );
          return;
        }
        res.writeHead(404);
        res.end("{}");
        return;
      }
      if (url.pathname === "/health") {
        res.end("ok");
        return;
      }
      const preparation = /^\/(preparation|delivery-b)\.git\//.test(
        url.pathname,
      );
      if (
        url.pathname === "/preparation.git/git-upload-pack" &&
        existsSync("/tmp/hold-lease")
      ) {
        writeFileSync("/tmp/seen-lease", "cloning");
        while (!res.destroyed && existsSync("/tmp/hold-lease"))
          await new Promise((resolve) => setTimeout(resolve, 50));
        if (res.destroyed) return;
      }
      if (preparation && url.pathname.endsWith("/info/refs")) {
        if (existsSync("/tmp/hold-preparation")) {
          writeFileSync("/tmp/seen-preparation", "waiting");
          for (
            let index = 0;
            index < 600 &&
            !res.destroyed &&
            existsSync("/tmp/hold-preparation");
            index++
          )
            await new Promise((resolve) => setTimeout(resolve, 50));
          if (res.destroyed) return;
        }
        if (existsSync("/tmp/fail-preparation")) {
          res.writeHead(503).end("fixture-remote-secret");
          return;
        }
      }
      if (
        (preparation || url.pathname.startsWith("/private.git")) &&
        Buffer.from(
          (req.headers.authorization || "").replace(/^Basic /, ""),
          "base64",
        )
          .toString()
          .split(":")
          .slice(1)
          .join(":") !==
          (url.pathname.startsWith("/delivery-b.") &&
          existsSync("/tmp/rotated-token")
            ? "fixture-rotated-token"
            : "fixture-git-token")
      ) {
        res.writeHead(401, { "WWW-Authenticate": 'Basic realm="fixture"' });
        res.end();
        return;
      }
      if (url.pathname.startsWith("/slow.git"))
        await new Promise((resolve) => setTimeout(resolve, 800));
      // Branch discovery succeeds, but downloading the objects fails.
      if (
        url.pathname === "/clone-fails.git/git-upload-pack" &&
        req.method === "POST"
      ) {
        res.writeHead(503);
        res.end("fixture-remote-secret");
        return;
      }
      // Preflight ls-remote and receive-pack discovery succeed, then push fails mid-flight.
      if (
        url.pathname === "/push-drops.git/git-receive-pack" &&
        req.method === "POST"
      ) {
        res.writeHead(503);
        res.end("simulated-push-failure");
        return;
      }
      const child = spawn("git", ["http-backend"], {
        env: {
          PATH: process.env.PATH,
          GIT_PROJECT_ROOT: root,
          GIT_HTTP_EXPORT_ALL: "1",
          REQUEST_METHOD: req.method,
          PATH_INFO: url.pathname,
          QUERY_STRING: url.search.slice(1),
          CONTENT_TYPE: req.headers["content-type"] || "",
          HTTP_GIT_PROTOCOL: url.pathname.startsWith("/clone-fails.git")
            ? ""
            : req.headers["git-protocol"] || "",
        },
        stdio: ["pipe", "pipe", "ignore"],
      });
      let output = Buffer.alloc(0);
      child.stdout.on("data", (chunk) => {
        output = Buffer.concat([output, chunk]);
      });
      req.pipe(child.stdin);
      child.stdin.on("error", () => {});
      child.on("close", () => {
        // Lose only the acknowledgement, after git-http-backend has updated the ref.
        if (
          req.method === "POST" &&
          /^\/delivery-[ab]\.git\/git-receive-pack$/.test(url.pathname)
        ) {
          appendFileSync("/tmp/receive-log", url.pathname + "\n");
          if (
            url.pathname.startsWith("/delivery-b.") &&
            existsSync("/tmp/drop-reply")
          ) {
            res.writeHead(503).end("ack-lost");
            return;
          }
        }
        const separator = output.indexOf("\r\n\r\n");
        if (separator < 0) {
          res.writeHead(502);
          res.end();
          return;
        }
        let status = 200;
        const headers = {};
        for (const line of output
          .subarray(0, separator)
          .toString()
          .split("\r\n")) {
          const index = line.indexOf(":");
          const key = line.slice(0, index).trim(),
            value = line.slice(index + 1).trim();
          if (key.toLowerCase() === "status") status = parseInt(value);
          else headers[key] = value;
        }
        res.writeHead(status, headers);
        res.end(output.subarray(separator + 4));
      });
      child.on("error", () => {
        res.writeHead(502);
        res.end();
      });
    },
  )
  .listen(9443, "0.0.0.0");
