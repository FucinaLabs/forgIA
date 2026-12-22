import assert from "node:assert/strict";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import {
  createAgentSession,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import {
  createInMemoryCredentials,
  createTurnModelRuntime,
  createStaticResourceLoader,
  createFixtureAssistantMessage,
} from "../../worker-helpers.ts";
import { call } from "../../../tests/runner-lab/ipc.mjs";
import { checkScope } from "../../../tests/runner-lab/common.mjs";

checkScope();
const kind = process.argv[2];
const impl = kind === "implementation-worker";
const socket = "/channel/session";
const { history } = await call(socket, { op: "read" });
const file = "/tmp/session.jsonl";
rmSync(file, { force: true });
if (history) writeFileSync(file, history);
const cwd = impl ? "/tmp" : "/source";
const { credentials } = createInMemoryCredentials("fixture");
const previous = history
  .split("\n")
  .filter(
    (line) => line && JSON.parse(line).message?.role === "assistant",
  ).length;
const answer = process.env.TENANT + "-" + kind + "-" + (previous + 1);
let invoked = false;
const { modelRuntime, model } = await createTurnModelRuntime({
  provider: "fixture",
  model: "fixture",
  apiKey: "fixture",
  credentials,
  maxTokens: 1024,
  loadFixtureStream: async () => (m, context) => {
    const replies = context.messages.filter((msg) => msg.role === "assistant");
    assert.equal(replies.length, previous);
    if (previous)
      assert.equal(
        replies.at(-1).content[0].text,
        process.env.TENANT + "-" + kind + "-" + previous,
      );
    invoked = true;
    const stream = createAssistantMessageEventStream();
    const message = createFixtureAssistantMessage(
      m,
      [{ type: "text", text: answer }],
      "stop",
      { input: 8, output: 4 },
    );
    queueMicrotask(() => {
      stream.push({ type: "start", partial: message });
      stream.push({
        type: "text_delta",
        contentIndex: 0,
        delta: answer,
        partial: message,
      });
      stream.push({ type: "done", reason: "stop", message });
    });
    return stream;
  },
});
const { session } = await createAgentSession({
  cwd,
  agentDir: "/tmp/pi",
  modelRuntime,
  model,
  noTools: "builtin",
  excludeTools: ["powershell"],
  customTools: [],
  resourceLoader: createStaticResourceLoader(
    { skills: [], diagnostics: [] },
    "Fixture",
  ),
  sessionManager: SessionManager.open(file, "/tmp", cwd),
  settingsManager: SettingsManager.inMemory({ retry: { enabled: false } }),
});
try {
  assert(!session.getActiveToolNames().includes("bash"));
  const data = readFileSync("/source/" + process.env.TENANT, "utf8");
  if (impl) writeFileSync("/tmp/change", data + " patch");
  await session.prompt("fixture-" + data);
  assert(invoked);
  const saved = readFileSync(file, "utf8");
  assert(saved.includes(answer));
  assert(await call(socket, { op: "save", history: saved }));
} finally {
  session.dispose();
}
