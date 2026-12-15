import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";

const directory = mkdtempSync(join(tmpdir(), "forgia-pool-test-"));
const token = randomBytes(32).toString("hex");
const env = {
  ...process.env,
  FORGIA_PI_TOKEN: token,
  FORGIA_AI_WORKERS: "2",
  FORGIA_DB_PASSWORD: randomBytes(32).toString("hex"),
  BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
  FORGIA_BOOTSTRAP_TOKEN: randomBytes(32).toString("hex"),
  FORGIA_PORT: "4337",
  FORGIA_URL: "http://localhost:4337",
};
const compose = [
  "compose",
  "--project-directory",
  ".",
  "--env-file",
  "/dev/null",
  "-p",
  "forgia-pool-test",
  "-f",
  "compose.yaml",
  "-f",
  "tests/compose/worker-pool.yaml",
];
const docker = (args) =>
  execFileSync("docker", args, { env, encoding: "utf8" }).trim();
const command = (args) => {
  const result = spawnSync("docker", args, { env, stdio: "inherit" });
  assert.equal(result.status, 0, "Pool test command failed");
};
const base = "http://127.0.0.1:4339";
const headers = {
  connection: "close",
  authorization: `Bearer ${token}`,
  "content-type": "application/json",
};
const turn = (payload, options = {}) =>
  fetch(base + "/interview-turn", {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    ...options,
  });
async function until(predicate) {
  for (let i = 0; i < 100; i++) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Pool condition not reached");
}
const workers = () =>
  docker([...compose, "ps", "-q", "ai-worker"])
    .split("\n")
    .filter(Boolean);
const workerBusy = () =>
  workers().map(
    (id) =>
      JSON.parse(
        docker([
          "exec",
          id,
          "node",
          "--input-type=module",
          "-e",
          "import{readFileSync}from'node:fs';const r=await fetch('http://127.0.0.1:4320/health',{headers:{authorization:'Bearer '+readFileSync('/run/secrets/pi-runtime-token','utf8').trim()}});console.log(await r.text())",
        ]),
      ).busy,
  );
function repository(index) {
  const cwd = join(directory, `repository-${index}`);
  mkdirSync(cwd);
  const git = (args) =>
    execFileSync("git", args, {
      cwd,
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
    });
  git(["init", "-b", "main"]);
  writeFileSync(
    join(cwd, "payment.ts"),
    `export const fixtureMethod${index} = 'card-${index}';\n`,
  );
  git(["add", "payment.ts"]);
  git([
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.test",
    "commit",
    "-m",
    "Fixture",
  ]);
  return {
    id: randomUUID(),
    name: `Fixture ${index}`,
    commit: git(["rev-parse", "HEAD"]).toString().trim(),
    archive: git(["archive", "--format=tar", "HEAD"]).toString("base64"),
  };
}
try {
  const config = JSON.parse(docker([...compose, "config", "--format", "json"]));
  assert.equal(config.services["ai-worker"].deploy.replicas, 2);
  assert.ok(!JSON.stringify(config).includes("docker.sock"));
  command([...compose, "up", "--build", "-d", "--wait"]);
  assert.equal((await fetch("http://localhost:4337/api/health")).status, 200);
  assert.equal((await fetch(base + "/health")).status, 401);
  assert.equal(workers().length, 2);
  for (const id of workers()) {
    const inspected = JSON.parse(docker(["inspect", id]))[0];
    assert.equal(inspected.HostConfig.ReadonlyRootfs, true);
    assert.equal(inspected.Config.User, "1000:1000");
    assert.deepEqual(inspected.HostConfig.CapDrop, ["ALL"]);
    assert.equal(inspected.HostConfig.Memory, 512 * 1024 * 1024);
    assert.ok(inspected.Mounts.every((m) => m.Destination === "/run/secrets"));
  }
  const input = {
    topic: "Aggiungere il pagamento a rate",
    mode: "new",
    history: [],
    provider: "fixture",
    model: "fixture",
    apiKey: "",
    repositories: [repository(1), repository(2)],
  };
  assert.equal((await turn({ ...input, repositories: [] })).status, 400);
  const first = await turn(input);
  const question = await first.json();
  assert.equal(first.status, 200, JSON.stringify(question));
  assert.equal(question.reply.kind, "question");
  assert.ok(question.usage.input > 0);
  assert.ok(question.usage.output > 0);
  assert.equal(question.consulted.length, 2);
  const second = await turn({
    ...input,
    history: [
      {
        question: question.reply.question,
        answer: "fixture-answer-all-methods",
      },
    ],
  });
  const proposal = await second.json();
  assert.equal(second.status, 200, JSON.stringify(proposal));
  assert.equal(proposal.reply.kind, "proposal");
  assert.ok(proposal.usage.input > 0);
  assert.ok(proposal.usage.output > 0);
  assert.notEqual(proposal.executionId, question.executionId);
  assert.equal(
    (
      await turn({
        ...input,
        repositories: [
          {
            ...input.repositories[0],
            archive: Buffer.from("invalid").toString("base64"),
          },
        ],
      })
    ).status,
    502,
  );
  for (const [topic, expectedCode, expectedDetail] of [
    ["fixture-provider-error", "provider-limit", "Free usage limit reached"],
    [
      "fixture-provider-unknown",
      "provider-error",
      "Synthetic provider condition not mapped yet",
    ],
  ]) {
    const jobId = randomUUID();
    const response = await turn({
      ...input,
      topic,
      jobId,
      apiKey: "pool-fixture-secret",
    });
    assert.equal(response.status, 502);
    const failure = await response.json();
    assert.equal(failure.code, expectedCode);
    assert.equal(
      failure.detail,
      undefined,
      "Provider text stays in operator logs",
    );
    const logs = docker([
      ...compose,
      "logs",
      "--no-color",
      "--no-log-prefix",
      "pi-coordinator",
    ]);
    assert.ok(
      !logs.includes("pool-fixture-secret"),
      "No supplied key is logged",
    );
    assert.ok(
      !logs.includes("private payload"),
      "No request payload is logged",
    );
    const entries = logs.split("\n").flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
    const logged = entries.find(
      (entry) =>
        entry.event === "interview-turn-failed" && entry.jobId === jobId,
    );
    assert.equal(logged?.code, expectedCode);
    assert.ok(logged?.detail.includes(expectedDetail));
    assert.equal(logged?.provider, "fixture");
  }
  const a = turn({ ...input, topic: "fixture-hang" });
  const b = turn({ ...input, topic: "fixture-hang" });
  await until(() => workerBusy().filter(Boolean).length === 2);
  assert.equal((await turn(input)).status, 429);
  assert.equal((await a).status, 504);
  assert.equal((await b).status, 504);
  await until(() => workerBusy().every((x) => !x));
  const controller = new AbortController();
  const disconnected = turn(
    { ...input, topic: "fixture-hang" },
    { signal: controller.signal },
  ).catch(() => undefined);
  await until(() => workerBusy().some(Boolean));
  controller.abort();
  await disconnected;
  await until(() => workerBusy().every((x) => !x));
  assert.equal((await turn(input)).status, 200);
  command([...compose, "restart", "pi-coordinator"]);
  await until(async () => {
    try {
      return (await fetch(base + "/health", { headers })).ok;
    } catch {
      return false;
    }
  });
  assert.equal((await turn(input)).status, 200);
  env.FORGIA_AI_WORKERS = "1";
  command([...compose, "up", "-d", "--wait"]);
  assert.equal(
    workers().length,
    1,
    "Changing .env replica count rescales the pool",
  );
  assert.equal((await turn(input)).status, 200);
  console.log(
    "Worker pool: full stack boot, two replicas, authentication, fixture interview, failure, saturation, timeout, cancellation and restart passed.",
  );
} finally {
  command([...compose, "down", "--volumes", "--remove-orphans"]);
  rmSync(directory, { recursive: true, force: true });
}
