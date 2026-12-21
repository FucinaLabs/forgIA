import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

test("Pi executes fetch_url from ticket, answer, knowledge and document under transport and output limits", async (t) => {
  const cwd = fileURLToPath(new URL("../", import.meta.url));
  const root = await mkdtemp(join(tmpdir(), "forgia-pages-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const id = randomUUID();
  const path = [randomUUID(), randomUUID(), id].join("/");
  await mkdir(join(root, path), { recursive: true });
  const page = (name: string) => "https://pages.example.test/" + name;
  const knowledge = (name: string) => [
    { title: "Links", category: "conventions", content: page(name) },
  ];
  const check = (
    fields: object,
    url: string,
    requests: string[],
    text: string,
    failed = false,
    length = text.length,
  ) => {
    const child = spawnSync(
      process.execPath,
      ["--import", "./tests/providers.mjs", "worker.ts"],
      {
        cwd,
        encoding: "utf8",
        timeout: 20000,
        env: {
          PATH: process.env.PATH,
          HOME: root,
          TMPDIR: root,
          PI_OFFLINE: "1",
          PI_CODING_AGENT_DIR: root,
          FORGIA_PI_FIXTURE: "1",
          FORGIA_REPOS_DIR: root,
          FORGIA_SKILLS_DIR: resolve(cwd, "../skills"),
          FORGIA_AI_MAX_TOOL_CALLS: "1",
          FORGIA_COVERAGE_DIR: process.env.FORGIA_COVERAGE_DIR,
          NODE_OPTIONS: process.env.NODE_OPTIONS,
        },
        input:
          JSON.stringify({
            topic: "Review linked page",
            mode: "new",
            history: [],
            provider: "fixture",
            model: "fixture",
            apiKey: "",
            repositories: [{ id, name: "Local", path, commit: "b".repeat(40) }],
            ...fields,
          }) + "\n",
      },
    );
    assert.equal(child.status, 0, child.stderr + child.stdout.slice(-600));
    const records = child.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      records.filter((r) => r.stream?.type === "tool").map((r) => r.stream),
      [{ type: "tool", tool: "fetch_url", detail: url }],
    );
    assert.deepEqual(JSON.parse(records.at(-1).result.reply.question), {
      failed,
      requests,
      text,
      length,
    });
  };
  check(
    { mode: "existing", topic: page("ticket") },
    page("ticket"),
    ["/ticket", "/article"],
    "Testo pubblico",
  );
  check(
    { history: [{ question: "Reference?", answer: page("answer") }] },
    page("answer"),
    ["/answer"],
    "a".repeat(100),
    false,
    16000,
  );
  check(
    { projectKnowledge: knowledge("project") },
    page("project"),
    ["/project"],
    "Contenuto non testuale o binario non leggibile.",
  );
  check(
    { organizationKnowledge: knowledge("org") },
    page("org"),
    ["/org"],
    "url-not-allowed",
    true,
  );
  check(
    {
      attachments: {
        images: [],
        documents: [
          {
            kind: "link",
            name: "Page",
            content: "reference",
            url: page("unavailable"),
          },
        ],
      },
    },
    page("unavailable"),
    ["/unavailable"],
    "Impossibile leggere la pagina (HTTP 503).",
  );
  const local = "http://127.0.0.1/private";
  check({ topic: local }, local, [], "url-not-allowed", true);
  check(
    { topic: page("loop") },
    page("loop"),
    Array(4).fill("/loop"),
    "too-many-redirects",
    true,
  );
});
