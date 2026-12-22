import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
  patchResultSchema,
  stepIntentSchema,
} from "../../shared/schemas/execution.ts";
import { acceptStepReceipt } from "../../server/domains/implementations/execution-step.ts";
import {
  availableRunners,
  composeRunnerId,
} from "../../server/domains/implementations/placement.ts";
import { cloneReceiptSchema } from "../../server/domains/implementations/preparation-executor.ts";

const organizationId = randomUUID();
const assignment = {
  version: 1,
  runnerId: randomUUID(),
  organizationId,
  projectId: randomUUID(),
  implementationId: randomUUID(),
  jobId: randomUUID(),
  attempt: 2,
  deadlineAt: new Date().toISOString(),
};
const repo = {
  id: randomUUID(),
  resourceId: randomUUID(),
  generation: null,
  name: "one",
  baseBranch: "main",
  baseCommit: "a".repeat(40),
};
const request = {
  assignment,
  stepId: randomUUID(),
  role: "coder",
  cycle: 0,
  maxReviewCycles: 2,
  branchName: "fix",
  timeoutMs: 10000,
  provider: "fixture",
  model: "fixture",
  ticket: { id: "T", title: "T", description: "", status: "" },
  repositories: [repo],
  task: "fix",
  context: { userFollowups: [], history: [] },
};

test("execution accepts only logical identities and no local capability or credentials", () => {
  assert.ok(stepIntentSchema.safeParse(request).success);
  for (const extra of [
    { sandboxId: 2500 },
    { path: "/web" },
    { apiKey: "fixture" },
    { leaseToken: randomUUID() },
    { baseUrl: "https://example.test" },
    { credential: {} },
    { sessionKey: randomUUID() },
    { repositories: [repo, repo] },
    { repositories: [{ ...repo, path: "/web" }] },
    { repositories: [{ ...repo, generation: "../web" }] },
  ])
    assert.equal(
      stepIntentSchema.safeParse({ ...request, ...extra }).success,
      false,
    );
  for (const entry of [
    { status: "passed", exitCode: 2 },
    { status: "skipped", exitCode: null },
    { status: "passed", exitCode: 0, jobId: randomUUID() },
  ])
    assert.equal(patchResultSchema.safeParse(entry).success, false);
  const clone = { baseCommit: repo.baseCommit, rules: [], revision: 1 };
  assert.ok(cloneReceiptSchema.safeParse(clone).success);
  assert.equal(
    cloneReceiptSchema.safeParse({ ...clone, workspaceDir: "/web" }).success,
    false,
  );
});

test("receipt cannot redirect a result across attempts, steps, tenants, workspaces or roles", () => {
  const intent = stepIntentSchema.parse(request);
  const output = {
    role: "coder",
    summary: "done",
    skillVersion: "a".repeat(64),
  };
  const receipt = { assignment, stepId: request.stepId, output };
  assert.deepEqual(acceptStepReceipt(intent, receipt), output);
  const mismatches = [
    "runnerId",
    "jobId",
    "organizationId",
    "projectId",
    "implementationId",
  ].map((key) => ({ [key]: randomUUID() }));
  for (const mismatch of [
    ...mismatches,
    { attempt: 1 },
    { version: 2 },
    { deadlineAt: new Date(0).toISOString() },
  ])
    assert.throws(() =>
      acceptStepReceipt(intent, {
        ...receipt,
        assignment: { ...assignment, ...mismatch },
      }),
    );
  for (const extra of [
    { stepId: randomUUID() },
    { generation: randomUUID() },
    {
      output: {
        role: "planner",
        plan: "wrong",
        skillVersion: output.skillVersion,
      },
    },
  ])
    assert.throws(() => acceptStepReceipt(intent, { ...receipt, ...extra }));
});

test("one organization can offer several independent runners and separate resource ceilings", () => {
  const a = {
    id: randomUUID(),
    organizationId,
    available: true,
    draining: false,
    interview: 4,
    implementation: 3,
  };
  const b = { ...a, id: randomUUID(), implementation: 0 };
  const offers = [
    a,
    b,
    { ...a, id: randomUUID(), available: false },
    { ...a, id: randomUUID(), draining: true },
  ];
  assert.deepEqual(
    availableRunners(offers, "interview").map((r) => r.id),
    [a.id, b.id],
  );
  assert.deepEqual(availableRunners(offers, "implementation"), [
    { id: a.id, organization: organizationId, capacity: 3 },
  ]);
  for (const rows of [
    [a, a],
    [{ ...a, id: composeRunnerId }],
    [{ ...a, implementation: -1 }],
  ])
    assert.throws(() => availableRunners(rows, "implementation"));
});
