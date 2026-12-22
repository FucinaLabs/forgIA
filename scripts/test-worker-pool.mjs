import { oauthProbe } from "../runtime/tests/pool-http.mjs";
import { collectContainers } from "./instrumentation/containers.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  readFileSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";

const directory = mkdtempSync(join(tmpdir(), "forgia-pool-test-"));
const token = randomBytes(32).toString("hex");
const env = {
  ...process.env,
  FORGIA_PI_TOKEN: token,
  FORGIA_AI_WORKERS: "2",
  FORGIA_IMPL_WORKER_FILE_BYTES: "1048576",
  FORGIA_DB_PASSWORD: randomBytes(32).toString("hex"),
  FORGIA_DB_APP_PASSWORD: randomBytes(32).toString("hex"),
  FORGIA_DB_SCHEDULER_PASSWORD: randomBytes(32).toString("hex"),
  FORGIA_DB_MIGRATOR_PASSWORD: randomBytes(32).toString("hex"),
  BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
  FORGIA_BOOTSTRAP_TOKEN: randomBytes(32).toString("hex"),
  FORGIA_PORT: "4337",
  FORGIA_BIND_ADDRESS: "127.0.0.1",
  FORGIA_URL: "http://localhost:4337",
};
const compose = [
  "compose",
  "--project-directory",
  ".",
  "--env-file",
  "/dev/null",
  "-p",
  `forgia-pool-test-${randomUUID()}`,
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
const forgiaContainer = () => docker([...compose, "ps", "-q", "forgia"]);
const coordinatorContainer = () =>
  docker([...compose, "ps", "-q", "pi-coordinator"]);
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
const orgId = "00000000-0000-4000-8000-000000000001";
const projectId = "00000000-0000-4000-8000-000000000099";
function repository(index) {
  const id = randomUUID();
  const commit = String(index).repeat(40).slice(0, 40);
  const path = `${orgId}/${projectId}/${id}`;
  docker([
    "exec",
    forgiaContainer(),
    "node",
    "--input-type=module",
    "-e",
    `import{mkdirSync,writeFileSync}from'node:fs';mkdirSync('/var/lib/forgia/repos/${path}',{recursive:true});writeFileSync('/var/lib/forgia/repos/${path}/payment.ts',"export const fixtureMethod${index} = 'card-${index}';\\n");`,
  ]);
  return {
    id,
    name: `Fixture ${index}`,
    commit,
    path,
  };
}
try {
  const config = JSON.parse(docker([...compose, "config", "--format", "json"]));
  assert.equal(config.services["ai-worker"].deploy.replicas, 2);
  assert.equal(config.services.migrator.image, config.services.forgia.image);
  assert.ok(!JSON.stringify(config).includes("docker.sock"));
  for (const service of Object.values(config.services)) {
    if (service.build) assert.match(service.image, /:pool-test$/);
    for (const port of service.ports ?? [])
      assert.equal(port.host_ip, "127.0.0.1");
  }
  command([...compose, "up", "--build", "-d", "--wait"]);
  assert.equal((await fetch("http://localhost:4337/api/health")).status, 200);
  assert.equal((await fetch(base + "/health")).status, 401);
  assert.equal(workers().length, 2);
  for (const id of workers()) {
    const inspected = JSON.parse(docker(["inspect", id]))[0];
    assert.equal(inspected.HostConfig.ReadonlyRootfs, true);
    assert.equal(inspected.Config.User, "1000:1000");
    assert.deepEqual(inspected.HostConfig.CapDrop, ["ALL"]);
    assert.equal(inspected.HostConfig.Memory, 1024 * 1024 * 1024);
    assert.ok(
      inspected.Mounts.every((m) =>
        ["/run/secrets", "/repos", "/sessions"].includes(m.Destination),
      ),
    );
    const secretsMount = inspected.Mounts.find(
      (m) => m.Destination === "/run/secrets",
    );
    const reposMount = inspected.Mounts.find((m) => m.Destination === "/repos");
    assert.equal(secretsMount?.RW, false);
    assert.equal(reposMount?.RW, false);
  }
  // Verify the live implementation sandbox, including per-step identities.
  const implWorkerId = docker([...compose, "ps", "-q", "impl-worker"]);
  assert.ok(implWorkerId, "expected running impl-worker container");
  // Check live network membership without sending traffic to other services.
  const ids = docker([...compose, "ps", "-q"])
    .split("\n")
    .filter(Boolean);
  const networkIds = docker([
    "inspect",
    "--format",
    '{{index .Config.Labels "com.docker.compose.service"}}{{range .NetworkSettings.Networks}} {{.NetworkID}}{{end}}',
    ...ids,
  ])
    .split("\n")
    .map((line) => {
      const [service, ...networks] = line.split(" ");
      return { service, networks };
    });
  const runnerId = docker([...compose, "ps", "-q", "forgia-runner"]);
  const runner = JSON.parse(docker(["inspect", runnerId]))[0];
  assert.equal(runner.HostConfig.ReadonlyRootfs, true);
  assert.deepEqual(runner.HostConfig.CapDrop, ["ALL"]);
  assert.deepEqual(Object.keys(runner.NetworkSettings.Ports), []);
  assert.deepEqual(runner.Mounts.map((m) => m.Destination).sort(), [
    "/var/lib/forgia/node",
    "/var/lib/forgia/runner-bootstrap",
  ]);
  const runnerLinks = networkIds.find(
    (entry) => entry.service === "forgia-runner",
  ).networks;
  assert.equal(runnerLinks.length, 1);
  assert.deepEqual(
    networkIds
      .filter((entry) => entry.networks.includes(runnerLinks[0]))
      .map((entry) => entry.service)
      .sort(),
    ["forgia", "forgia-runner"],
  );
  const workerLinks = networkIds.find(
    (entry) => entry.service === "impl-worker",
  ).networks;
  const peers = networkIds.filter(
    (entry) =>
      entry.service !== "impl-worker" &&
      entry.networks.some((network) => workerLinks.includes(network)),
  );
  assert.deepEqual(
    peers.map((entry) => entry.service),
    ["impl-coordinator"],
  );
  const control = peers[0].networks.find((network) =>
    workerLinks.includes(network),
  );
  assert.equal(
    docker(["network", "inspect", "--format", "{{.Internal}}", control]),
    "true",
  );
  const launch = config.services["impl-worker"].command;
  assert.equal(launch.at(-1), "impl-worker-server.ts");
  const { Mounts: mounts, HostConfig: isolation } = JSON.parse(
    docker(["inspect", implWorkerId]),
  )[0];
  assert.equal(isolation.ReadonlyRootfs, true);
  for (const [name, bytes] of [
    ["fsize", 1048576],
    ["core", 0],
  ]) {
    const limit = isolation.Ulimits.find((item) => item.Name === name);
    assert.equal(limit?.Hard, bytes);
    assert.equal(limit?.Soft, bytes);
  }
  assert.equal(isolation.IpcMode, "none");
  assert.ok(
    mounts.some(
      (mount) =>
        mount.Destination === "/workspaces" &&
        mount.Name.endsWith("_impl-steps"),
    ),
  );
  assert.ok(!mounts.some((mount) => mount.Name?.endsWith("_impl-workspaces")));
  const probe = [
    "exec",
    implWorkerId,
    ...launch.slice(0, -1),
    "--input-type=module",
    "-e",
    readFileSync("runtime/tests/implementation-step-probe.mjs", "utf8"),
  ];
  const restarts = () =>
    Number(docker(["inspect", "--format", "{{.RestartCount}}", implWorkerId]));
  for (const [mode, marker] of [
    ["orphan", /Detached probe started/],
    ["cancel", /Cancelling active build (\/workspaces\/[a-f0-9/-]+)/],
  ]) {
    const before = restarts();
    const result = spawnSync("docker", [...probe, mode], {
      env,
      timeout: 45000,
      encoding: "utf8",
    });
    assert.ifError(result.error);
    assert.match(result.stdout, marker);
    assert.notEqual(
      result.status,
      0,
      "a worker with unverified cleanup must not report success",
    );
    await until(() => restarts() > before);
    await until(
      () =>
        docker([
          "inspect",
          "--format",
          "{{.State.Health.Status}}",
          implWorkerId,
        ]) === "healthy",
    );
    if (mode === "cancel") {
      const gate = result.stdout.match(marker)[1];
      assert.equal(
        docker(["exec", implWorkerId, "stat", "-c", "%a", gate]),
        "700",
      );
    }
  }
  await oauthProbe(base, headers, until);
  const completedSession = docker(probe).match(
    /Completed session ([a-f0-9-]{36})/,
  );
  assert.ok(completedSession);
  const verifySession = (kind, id) =>
    docker([
      "exec",
      docker([...compose, "ps", "-q", kind + "-coordinator"]),
      "node",
      "--input-type=module",
      "-e",
      readFileSync("runtime/tests/session-probe.mjs", "utf8"),
      kind,
      id,
    ]);
  verifySession("impl", completedSession[1]);
  const secretStat = JSON.parse(
    docker([
      "exec",
      implWorkerId,
      "node",
      "--input-type=module",
      "-e",
      "import{statSync}from'node:fs';const s=statSync('/run/secrets/pi-runtime-token');console.log(JSON.stringify({mode:s.mode&0o777,uid:s.uid,gid:s.gid}))",
    ]),
  );
  assert.deepEqual(secretStat, { mode: 0o600, uid: 1000, gid: 1000 });
  const sandboxProbe = JSON.parse(
    docker([
      "exec",
      implWorkerId,
      "setpriv",
      "--reuid=1001",
      "--regid=1000",
      "--clear-groups",
      "--inh-caps=-all",
      "--ambient-caps=-all",
      "--bounding-set=-all",
      "--",
      "node",
      "--input-type=module",
      "-e",
      [
        "import{readFileSync}from'node:fs';",
        "let tokenErr='';try{readFileSync('/run/secrets/pi-runtime-token');}catch(e){tokenErr=e.code;}",
        "let envErr='';try{readFileSync('/proc/1/environ');}catch(e){envErr=e.code;}",
        "let canEscalate=true;try{process.setuid(1000);}catch{canEscalate=false;}",
        "const status=readFileSync('/proc/self/status','utf8');",
        "const caps=Object.fromEntries(['CapInh','CapPrm','CapEff','CapBnd','CapAmb','NoNewPrivs'].map(k=>[k,(status.match(new RegExp('^'+k+':\\\\s*(\\\\S+)','m'))||[])[1]]));",
        "console.log(JSON.stringify({uid:process.getuid(),gid:process.getgid(),tokenErr,envErr,canEscalate,caps}));",
      ].join(""),
    ]),
  );
  assert.equal(sandboxProbe.uid, 1001);
  assert.equal(sandboxProbe.gid, 1000);
  assert.equal(sandboxProbe.tokenErr, "EACCES");
  assert.equal(sandboxProbe.envErr, "EACCES");
  assert.equal(sandboxProbe.canEscalate, false);
  assert.equal(sandboxProbe.caps.NoNewPrivs, "1");
  for (const cap of ["CapInh", "CapPrm", "CapEff", "CapAmb"]) {
    assert.equal(
      sandboxProbe.caps[cap],
      "0000000000000000",
      `expected ${cap} zeroed for sandbox UID 1001`,
    );
  }
  assert.ok(
    ["0000000000000000", "00000000000000e0"].includes(sandboxProbe.caps.CapBnd),
    `unexpected CapBnd for sandbox UID 1001: ${sandboxProbe.caps.CapBnd}`,
  );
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
  const sessionKey = randomUUID();
  const streamJobId = randomUUID();
  const firstPromise = turn({ ...input, sessionKey, jobId: streamJobId });
  const streamRes = await fetch(`${base}/stream/${streamJobId}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(streamRes.status, 200);
  const streamText = await streamRes.text();
  assert.match(streamText, /"type":"text"/);
  assert.match(streamText, /"type":"done"/);
  const first = await firstPromise;
  const question = await first.json();
  assert.equal(first.status, 200, JSON.stringify(question));
  assert.equal(question.reply.kind, "question");
  assert.ok(question.usage.input > 0);
  assert.ok(question.usage.output > 0);
  assert.equal(
    question.consulted.length,
    2,
    JSON.stringify({ question, streamText }),
  );
  const second = await turn({
    ...input,
    sessionKey,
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
  const forcedProposal = await turn({
    ...input,
    forceProposal: true,
  });
  assert.equal(forcedProposal.status, 200);
  assert.equal((await forcedProposal.json()).reply.kind, "proposal");
  // Find, two reads and the proposal fit. One more list exhausts the
  // shared budget before the proposal, even on a recovery prompt.
  const limitedTurn = await turn({
    ...input,
    forceProposal: true,
    topic: "fixture-tool-limit",
  });
  assert.equal(limitedTurn.status, 502);
  assert.equal((await limitedTurn.json()).code, "tool-limit");
  const naturalQuestion = await turn({
    ...input,
    topic: "fixture-natural-question",
  });
  assert.equal(naturalQuestion.status, 200);
  assert.deepEqual((await naturalQuestion.json()).reply, {
    kind: "question",
    question: "Domanda naturale in Markdown senza tool?",
  });
  const organizationKnowledge = await turn({
    ...input,
    topic: "fixture-organization-knowledge",
    organizationKnowledge: [
      {
        title: "Runtime organization knowledge fixture",
        category: "conventions",
        content: "Organization knowledge fixture marker",
      },
    ],
  });
  assert.equal(organizationKnowledge.status, 200);
  assert.deepEqual((await organizationKnowledge.json()).reply, {
    kind: "question",
    question: "Organization knowledge inherited.",
  });
  const epoch = await turn({ ...input, sessionKey, sessionEpoch: 2 });
  assert.equal(epoch.status, 200);
  assert.equal((await epoch.json()).reply.kind, "question");
  verifySession("pi", sessionKey);
  const sessionFileCount = Number(
    docker([
      "exec",
      coordinatorContainer(),
      "node",
      "--input-type=module",
      "-e",
      `import{readdirSync}from'node:fs';console.log(readdirSync('/sessions/${sessionKey}').length)`,
    ]),
  );
  assert.ok(sessionFileCount >= 1);
  assert.equal(
    (
      await fetch(`${base}/release/${sessionKey}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      })
    ).status,
    200,
  );
  const afterReleaseExists = docker([
    "exec",
    coordinatorContainer(),
    "node",
    "--input-type=module",
    "-e",
    `import{existsSync}from'node:fs';console.log(existsSync('/sessions/${sessionKey}'))`,
  ]);
  assert.equal(afterReleaseExists, "false");
  assert.equal(
    (
      await turn({
        ...input,
        repositories: [
          {
            ...input.repositories[0],
            path: `${orgId}/${projectId}/00000000-0000-4000-8000-000000000999`,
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
  const queuedJobId = randomUUID();
  const queued = turn({ ...input, jobId: queuedJobId });
  await until(async () => {
    const progress = await (
      await fetch(`${base}/progress/${queuedJobId}`, { headers })
    ).json();
    return (
      progress.stage === "queued" &&
      progress.queuePosition === 1 &&
      progress.queueLength === 1
    );
  });
  assert.equal((await turn(input)).status, 429);
  assert.equal((await queued).status, 429);
  assert.equal((await a).status, 504);
  assert.equal((await b).status, 504);
  await until(() => workerBusy().every((x) => !x));
  const abortableA = new AbortController();
  const hangingSession = randomUUID();
  const hangingA = turn(
    { ...input, topic: "fixture-hang", sessionKey: hangingSession },
    { signal: abortableA.signal },
  ).catch(() => undefined);
  const hangingB = turn({ ...input, topic: "fixture-hang" });
  await until(() => workerBusy().filter(Boolean).length === 2);
  assert.equal(
    (
      await fetch(`${base}/release/${hangingSession}`, {
        method: "POST",
        headers,
      })
    ).status,
    409,
    "An active session cannot be removed by cleanup",
  );
  assert.equal(
    (
      await fetch(base + "/sessions/" + hangingSession + "/prune", {
        headers,
        method: "POST",
        body: JSON.stringify({ epoch: 1 }),
      })
    ).status,
    409,
  );
  const drainedJobId = randomUUID();
  const drained = turn({ ...input, jobId: drainedJobId });
  await until(async () => {
    const progress = await (
      await fetch(`${base}/progress/${drainedJobId}`, { headers })
    ).json();
    return progress.stage === "queued" && progress.queuePosition === 1;
  });
  abortableA.abort();
  await hangingA;
  assert.equal((await drained).status, 200);
  assert.equal((await hangingB).status, 504);
  await until(() => workerBusy().every((x) => !x));
  const queuedAbort = new AbortController();
  const busyA = turn({ ...input, topic: "fixture-hang" });
  const busyB = turn({ ...input, topic: "fixture-hang" });
  await until(() => workerBusy().filter(Boolean).length === 2);
  const poolState = async () =>
    (await fetch(base + "/metrics", { headers })).json();
  const prior = (await poolState()).counters;
  const cancelledJobId = randomUUID();
  const cancelledQueued = turn(
    { ...input, jobId: cancelledJobId },
    { signal: queuedAbort.signal },
  ).catch(() => undefined);
  await until(async () => {
    const progress = await (
      await fetch(`${base}/progress/${cancelledJobId}`, { headers })
    ).json();
    return progress.stage === "queued";
  });
  queuedAbort.abort();
  await cancelledQueued;
  // Fetch rejects locally before the coordinator necessarily sees the FIN.
  // Require an actual cancellation, with both slots still busy, before admission.
  await until(async () => {
    const { live, counters } = await poolState();
    assert.equal(counters.queueTimedOut, prior.queueTimedOut);
    assert.equal(live.activeTurns, 2);
    return (
      live.queuedTurns === 0 && counters.turnsAborted === prior.turnsAborted + 1
    );
  });
  const replacementJobId = randomUUID();
  const replacement = turn({ ...input, jobId: replacementJobId });
  await until(async () => {
    const progress = await (
      await fetch(`${base}/progress/${replacementJobId}`, { headers })
    ).json();
    return progress.stage === "queued" && progress.queuePosition === 1;
  });
  assert.equal((await replacement).status, 429);
  assert.equal((await busyA).status, 504);
  assert.equal((await busyB).status, 504);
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
  const metricsRes = await fetch(base + "/metrics", { headers });
  assert.equal(metricsRes.status, 200);
  const metricsBeforeScale = await metricsRes.json();
  assert.equal(metricsBeforeScale.config.concurrency, 2);
  assert.equal(metricsBeforeScale.config.queueLimit, 1);
  assert.equal(metricsBeforeScale.config.queueTimeoutMs, 1000);
  assert.equal(metricsBeforeScale.config.fixtureMode, true);
  assert.equal(metricsBeforeScale.workers.length, 2);
  assert.ok(metricsBeforeScale.counters.turnsSucceeded >= 5);
  assert.ok(metricsBeforeScale.counters.turnsBusy >= 1);
  assert.ok(metricsBeforeScale.counters.turnsTimeout >= 1);
  assert.ok(metricsBeforeScale.live.maxQueueDepth >= 1);
  assert.ok(metricsBeforeScale.memory.rssBytes > 0);
  assert.ok(
    metricsBeforeScale.workers.every(
      (w) =>
        w.status === "ok" &&
        (w.memory?.rssBytes ?? 0) > 0 &&
        typeof w.maxToolCalls === "number",
    ),
  );
  const services = [
    "pi-coordinator",
    "ai-worker",
    "impl-coordinator",
    "impl-worker",
  ];
  // A cancelled answer must not replace the durable checkpoint, even if
  // the coordinator is restarted before the next request.
  const resumeKey = randomUUID();
  const checkpoint = await turn({ ...input, sessionKey: resumeKey });
  assert.equal(checkpoint.status, 200);
  const { reply } = await checkpoint.json();
  const checkpointHash = () =>
    docker([
      "exec",
      coordinatorContainer(),
      "sha256sum",
      "/sessions/" + resumeKey + "/epoch-0.jsonl",
    ]);
  const saved = checkpointHash();
  const interruption = new AbortController();
  const pending = turn(
    {
      ...input,
      sessionKey: resumeKey,
      history: [{ question: reply.question, answer: "fixture-hang" }],
    },
    { signal: interruption.signal },
  ).catch((error) => error);
  await until(() => workerBusy().some(Boolean));
  interruption.abort();
  assert.equal((await pending).name, "AbortError");
  await until(() => workerBusy().every((b) => !b));
  assert.equal(checkpointHash(), saved);
  await collectContainers(compose, services, env);
  command([...compose, "restart", "pi-coordinator"]);
  await until(async () => {
    try {
      return (await fetch(base + "/health", { headers })).ok;
    } catch {
      return false;
    }
  });
  assert.equal((await turn(input)).status, 200);
  assert.equal(checkpointHash(), saved);
  const resumed = await turn({
    ...input,
    sessionKey: resumeKey,
    history: [
      { question: reply.question, answer: "fixture-answer-all-methods" },
    ],
  });
  assert.equal(resumed.status, 200);
  const restored = await resumed.json();
  assert.equal(restored.reply.kind, "proposal");
  assert.match(restored.reply.description, /fixtureMethod1/);
  assert.deepEqual(restored.usage, {
    input: 2,
    output: 2,
    cacheRead: 0,
    cacheWrite: 0,
  });
  assert.notEqual(checkpointHash(), saved);
  assert.equal(
    (await fetch(base + "/release/" + resumeKey, { method: "POST", headers }))
      .status,
    200,
  );
  // Restart the control plane with the original CA and database. The node
  // must authenticate again and rotate in place without another invitation.
  const database = docker([...compose, "ps", "-q", "database"]);
  const registry = () =>
    docker([
      "exec",
      database,
      "psql",
      "-U",
      "forgia_admin",
      "-d",
      "forgia",
      "-Atc",
      "SELECT id,fingerprint FROM public.forgia_runner WHERE bootstrap AND version=1 AND revoked_at IS NULL",
    ]);
  const before = registry().split("|");
  assert.ok(before[0] && before[1]);
  command([...compose, "restart", "--timeout", "3", "forgia"]);
  command(["kill", "--signal=HUP", runnerId]);
  for (let i = 0; i < 60; i++) {
    const [id, fingerprint] = registry().split("|");
    assert.equal(id, before[0]);
    if (fingerprint && fingerprint !== before[1]) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  assert.notEqual(
    registry().split("|")[1],
    before[1],
    "runner did not rotate after Web restart",
  );
  assert.equal(
    docker(["inspect", "--format", "{{.RestartCount}}", runnerId]),
    "0",
  );
  console.log(
    "Compose runner: isolated mounts and network, reconnect and certificate rotation passed",
  );
  env.FORGIA_AI_WORKERS = "1";
  command([...compose, "up", "-d", "--wait"]);
  assert.equal(
    workers().length,
    1,
    "Changing .env replica count rescales the pool",
  );
  assert.equal((await turn(input)).status, 200);
  const metricsAfterScale = await (
    await fetch(base + "/metrics", { headers })
  ).json();
  assert.equal(metricsAfterScale.config.concurrency, 1);
  assert.equal(metricsAfterScale.workers.length, 1);
  assert.ok(metricsAfterScale.counters.turnsSucceeded >= 1);
  console.log(
    "Worker pool: full stack boot, two replicas, authentication, fixture interview, failure, saturation, timeout, cancellation and restart passed.",
  );
  await collectContainers(compose, services, env);
} finally {
  command([...compose, "down", "--volumes", "--remove-orphans"]);
  rmSync(directory, { recursive: true, force: true });
}
