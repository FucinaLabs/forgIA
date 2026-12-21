import { translateMessage } from "../../shared/i18n/messages.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { aiModelChoices, type AiConnection } from "../../shared/schemas/ai.ts";
import {
  consumeSseStream,
  defaultImplementationBranchName,
  implementationCommandSchema,
  implementationCreateSchema,
  implementationErrorMessage,
  implementationProjectSettingsSchema,
  implementationReviewSchema,
  implementationSupervisorDecisionSchema,
  isValidGitBranchName,
  type ImplementationMessageRecord,
  type ImplementationRepoRecord,
} from "../../shared/schemas/implementations.ts";
import {
  parseImplementationLimit,
  implementationQueueLabel,
  implementationDiffKey,
  mergeTimelinePage,
  checkpointMeta,
  checkpointSummary,
  timelineLabel,
} from "../../app/utils/implementations.ts";
import {
  emitImplementationEvent,
  streamImplementationEvents,
  subscribeImplementationEvents,
} from "../../server/domains/implementations/events.ts";
import {
  deleteEncryptedDiffArtifact,
  readEncryptedDiffArtifact,
  writeEncryptedDiffArtifact,
} from "../../server/domains/implementations/artifact-storage.ts";
import { parsePorcelainZPaths } from "../../server/domains/repositories/git-workspace.ts";

const UUID_1 = "11111111-1111-4111-8111-111111111111";
const UUID_2 = "22222222-2222-4222-8222-222222222222";
const UUID_3 = "33333333-3333-4333-8333-333333333333";

test("isValidGitBranchName accepts safe branch names and rejects unsafe refs", () => {
  for (const valid of [
    "forgia/ticket-123-abcd1234",
    "feat/multi-repo_v2.1",
    "fix-1",
    "main",
  ]) {
    assert.equal(isValidGitBranchName(valid), true, valid);
  }
  for (const invalid of [
    "",
    "-bad",
    "/bad",
    "bad/",
    "bad.",
    "bad-",
    "a..b",
    "a//b",
    "a/.hidden",
    "a/./b",
    "branch.lock",
    "a.lock/b",
    "bad branch",
    "bad;rm",
    "bad$(id)",
    "bad~1",
    "bad^2",
    "a".repeat(121),
  ]) {
    assert.equal(isValidGitBranchName(invalid), false, invalid);
  }
});

test("defaultImplementationBranchName generates distinct valid branch names per implementation", () => {
  const first = defaultImplementationBranchName("PROJ-42", UUID_1);
  const second = defaultImplementationBranchName("PROJ-42", UUID_2);
  assert.ok(isValidGitBranchName(first));
  assert.ok(isValidGitBranchName(second));
  assert.notEqual(first, second);
  assert.ok(
    isValidGitBranchName(defaultImplementationBranchName("!!!", UUID_3)),
  );
});

test("manual AI choices preserve model delimiters and pin the selected connection for every role", () => {
  const account: AiConnection = {
    provider: "openai-compatible",
    model: "family::model::1",
    models: [],
    instanceId: UUID_1,
    isDefault: true,
    revision: 1,
  };
  const choice = aiModelChoices([account])[0]!;
  const replacement = aiModelChoices([{ ...account, instanceId: UUID_2 }])[0]!;
  assert.notEqual(choice.value, replacement.value);
  const input = {
    connectionId: UUID_1,
    ticketId: "123",
    repositoryIds: [UUID_3],
    ai: choice.ai,
    roleModels: { coder: replacement.ai },
  };
  const created = implementationCreateSchema.parse(input);
  assert.equal(created.ai?.model, account.model);
  assert.equal(created.ai?.instanceId, UUID_1);
  assert.equal(created.roleModels?.coder?.instanceId, UUID_2);
  const stale = { ...choice.ai, instanceId: undefined };
  assert.equal(
    implementationCreateSchema.safeParse({ ...input, ai: stale }).success,
    false,
  );
  assert.equal(
    implementationCreateSchema.safeParse({
      ...input,
      roleModels: { coder: stale },
    }).success,
    false,
  );
});

test("implementationCreateSchema enforces strict repo uniqueness, bounds, and ticket ID", () => {
  const valid = implementationCreateSchema.safeParse({
    connectionId: UUID_1,
    ticketId: "PROJ-123",
    repositoryIds: [UUID_2, UUID_3],
    timeoutMs: 7_200_000,
    maxReviewCycles: 5,
    workspaceRetentionDays: 0,
    artifactRetentionPushedDays: 0,
    artifactRetentionUnpushedDays: 90,
  });
  assert.equal(valid.success, true);

  assert.equal(
    implementationCreateSchema.safeParse({
      connectionId: UUID_1,
      ticketId: "123",
      repositoryIds: [UUID_2],
      workspaceRetentionDays: -1,
    }).success,
    false,
  );
  assert.equal(
    implementationCreateSchema.safeParse({
      connectionId: UUID_1,
      ticketId: "123",
      repositoryIds: [UUID_2],
      artifactRetentionPushedDays: 3651,
    }).success,
    false,
  );

  assert.equal(
    implementationCreateSchema.safeParse({
      connectionId: UUID_1,
      ticketId: "123",
      repositoryIds: [UUID_2, UUID_2],
    }).success,
    false,
  );
  assert.equal(
    implementationCreateSchema.safeParse({
      connectionId: UUID_1,
      ticketId: "123",
      repositoryIds: [],
    }).success,
    false,
  );
  assert.equal(
    implementationCreateSchema.safeParse({
      connectionId: UUID_1,
      ticketId: "bad ticket;id",
      repositoryIds: [UUID_2],
    }).success,
    false,
  );
  assert.equal(
    implementationCreateSchema.safeParse({
      connectionId: UUID_1,
      ticketId: "123",
      repositoryIds: [UUID_2],
      timeoutMs: 1000,
    }).success,
    false,
  );
  assert.equal(
    implementationCreateSchema.safeParse({
      connectionId: UUID_1,
      ticketId: "123",
      repositoryIds: [UUID_2],
      maxReviewCycles: 25,
    }).success,
    false,
  );
});

test("implementationCommandSchema enforces confirmed push and strict reconcile contract", () => {
  assert.equal(
    implementationCommandSchema.safeParse({
      action: "push",
      revision: 1,
      confirmed: false,
    }).success,
    false,
  );
  assert.equal(
    implementationCommandSchema.safeParse({
      action: "push",
      revision: 1,
      confirmed: true,
      branchName: "forgia/ticket-1-abcd1234",
    }).success,
    true,
  );
  assert.equal(
    implementationCommandSchema.safeParse({
      action: "reconcile",
      revision: 2,
      repositoryId: UUID_2,
      outcome: "pushed",
    }).success,
    true,
  );
  assert.equal(
    implementationCommandSchema.safeParse({
      action: "reconcile",
      revision: 2,
      repositoryId: UUID_2,
      outcome: "delete",
    }).success,
    false,
  );
});

test("implementationProjectSettingsSchema supports unlimited retention (0/null) and rejects invalid bounds", () => {
  assert.equal(
    implementationProjectSettingsSchema.safeParse({
      timeoutMs: 3_600_000,
      maxReviewCycles: 4,
      workspaceRetentionDays: 0,
      artifactRetentionPushedDays: 0,
      artifactRetentionUnpushedDays: 0,
    }).success,
    true,
  );
  assert.equal(
    implementationProjectSettingsSchema.safeParse({
      timeoutMs: null,
      maxReviewCycles: null,
      workspaceRetentionDays: null,
      artifactRetentionPushedDays: null,
      artifactRetentionUnpushedDays: null,
    }).success,
    true,
  );
  assert.equal(
    implementationProjectSettingsSchema.safeParse({
      timeoutMs: 14_400_000,
      maxReviewCycles: 6,
      workspaceRetentionDays: 14,
      artifactRetentionPushedDays: 30,
      artifactRetentionUnpushedDays: 90,
    }).success,
    true,
  );
  assert.equal(
    implementationProjectSettingsSchema.safeParse({
      timeoutMs: 3_600_000,
      maxReviewCycles: 4,
      workspaceRetentionDays: -1,
      artifactRetentionPushedDays: 0,
      artifactRetentionUnpushedDays: 0,
    }).success,
    false,
  );
  assert.equal(
    implementationProjectSettingsSchema.safeParse({
      timeoutMs: 3_600_000,
      maxReviewCycles: 4,
      workspaceRetentionDays: 0,
      artifactRetentionPushedDays: 3651,
      artifactRetentionUnpushedDays: 0,
    }).success,
    false,
  );
});

test("supervisor decision and review schemas validate structured agent outputs", () => {
  assert.equal(
    implementationSupervisorDecisionSchema.safeParse({
      action: "delegate",
      targetRole: "coder",
      task: "Implement feature",
      rationale: "Plan ready",
    }).success,
    true,
  );
  assert.equal(
    implementationSupervisorDecisionSchema.safeParse({
      action: "delegate",
      targetRole: "admin",
      task: "x",
      rationale: "y",
    }).success,
    false,
  );
  assert.equal(
    implementationReviewSchema.safeParse({
      verdict: "approved",
      summary: "All good",
      criteriaMet: true,
      findings: [],
    }).success,
    true,
  );
  assert.match(implementationErrorMessage("git-push-uncertain"), /incerto/i);
  assert.match(implementationErrorMessage("max-cycles-reached"), /massimo/i);
});

test("regression (Bug #8/#13): parsePorcelainZPaths handles spaces, UTF-8, and rename pairs", () => {
  const raw = Buffer.from(
    [
      "?? file with spaces.ts",
      "?? caffè/nota.md",
      "R  new-name.ts",
      "old-name.ts",
      "M  src/app.ts",
      "",
    ].join("\0"),
    "utf8",
  );
  const parsed = parsePorcelainZPaths(raw);
  assert.deepEqual(parsed.untracked, ["file with spaces.ts", "caffè/nota.md"]);
  assert.deepEqual(parsed.all, [
    "file with spaces.ts",
    "caffè/nota.md",
    "new-name.ts",
    "src/app.ts",
  ]);
});

test("regression (SSE): consumeSseStream supports spaced and compact data lines and stops on true", async () => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode('data: {"type":"stage","role":"coder"}\n\n'),
      );
      controller.enqueue(encoder.encode("data: not-json\n\n"));
      controller.enqueue(encoder.encode('data:{"type":"done"}\n\n'));
      controller.enqueue(
        encoder.encode('data: {"type":"stage","role":"late"}\n\n'),
      );
      controller.close();
    },
  });
  const received: { type?: string; role?: string }[] = [];
  await consumeSseStream(stream, new AbortController().signal, (ev) => {
    const item = ev as { type?: string; role?: string };
    received.push(item);
    return item.type === "done";
  });
  assert.deepEqual(received, [
    { type: "stage", role: "coder" },
    { type: "done" },
  ]);
});

test("regression (Bug #7): encrypted diff artifacts roundtrip and delete cleanly", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "forgia-impl-art-"));
  const prevFilesDir = process.env.FORGIA_FILES_DIR;
  const prevDb = process.env.DATABASE_URL;
  const prevAuth = process.env.BETTER_AUTH_SECRET;
  const prevBoot = process.env.FORGIA_BOOTSTRAP_TOKEN;
  process.env.FORGIA_FILES_DIR = dir;
  process.env.DATABASE_URL ||= "postgres://forgia:test@127.0.0.1:5432/forgia";
  process.env.BETTER_AUTH_SECRET ||= "s".repeat(40);
  process.env.FORGIA_BOOTSTRAP_TOKEN ||= "b".repeat(40);
  t.after(async () => {
    if (prevFilesDir === undefined) delete process.env.FORGIA_FILES_DIR;
    else process.env.FORGIA_FILES_DIR = prevFilesDir;
    if (prevDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDb;
    if (prevAuth === undefined) delete process.env.BETTER_AUTH_SECRET;
    else process.env.BETTER_AUTH_SECRET = prevAuth;
    if (prevBoot === undefined) delete process.env.FORGIA_BOOTSTRAP_TOKEN;
    else process.env.FORGIA_BOOTSTRAP_TOKEN = prevBoot;
    await rm(dir, { recursive: true, force: true });
  });

  await writeEncryptedDiffArtifact(
    UUID_1,
    UUID_2,
    UUID_3,
    "diff --git a/x b/x\n+ok\n",
  );
  assert.equal(
    await readEncryptedDiffArtifact(UUID_1, UUID_2, UUID_3),
    "diff --git a/x b/x\n+ok\n",
  );
  await deleteEncryptedDiffArtifact(UUID_1, UUID_2, UUID_3);
  await assert.rejects(() => readEncryptedDiffArtifact(UUID_1, UUID_2, UUID_3));
});

test("regression (Sol #5 & #6): implementationDiffKey invalidates on updates and mergeTimelinePage deduplicates", () => {
  const baseRepo: ImplementationRepoRecord = {
    id: UUID_1,
    repositoryId: UUID_2,
    repositoryName: "repo",
    baseBranch: "main",
    baseCommit: "a".repeat(40),
    headCommit: "b".repeat(40),
    diffStats: { filesChanged: 1, insertions: 2, deletions: 0 },
    hasDiffArtifact: true,
    pushState: "pending",
    pushedBranch: null,
    pushedCommit: null,
    pushedAt: null,
    lastErrorCode: null,
    hasSavedCredential: false,
    visibility: "public",
  };
  const key1 = implementationDiffKey(baseRepo, "2026-01-01T00:00:00.000Z");
  assert.notEqual(
    key1,
    implementationDiffKey(
      {
        ...baseRepo,
        diffStats: { ...baseRepo.diffStats!, reviewTree: "d".repeat(40) },
      },
      "2026-01-01T00:00:00.000Z",
    ),
  );
  assert.notEqual(
    key1,
    implementationDiffKey(
      { ...baseRepo, headCommit: "c".repeat(40) },
      "2026-01-01T00:00:00.000Z",
    ),
  );
  assert.notEqual(
    key1,
    implementationDiffKey(
      {
        ...baseRepo,
        diffStats: { filesChanged: 2, insertions: 5, deletions: 1 },
      },
      "2026-01-01T00:00:00.000Z",
    ),
  );
  assert.notEqual(
    key1,
    implementationDiffKey(
      { ...baseRepo, hasDiffArtifact: false },
      "2026-01-01T00:00:00.000Z",
    ),
  );
  assert.notEqual(
    key1,
    implementationDiffKey(baseRepo, "2026-01-01T00:01:00.000Z"),
  );

  const mkMsg = (seq: number): ImplementationMessageRecord => ({
    id: UUID_1,
    seq,
    role: "system",
    cycle: 0,
    kind: "status",
    content: `m${seq}`,
    metadata: {},
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  const merged = mergeTimelinePage(
    [mkMsg(1), mkMsg(2), mkMsg(3)],
    [mkMsg(3), mkMsg(4), mkMsg(5)],
  );
  assert.deepEqual(
    merged.map((m) => m.seq),
    [1, 2, 3, 4, 5],
  );
});

test("regression (SSE events): subscribeImplementationEvents isolates implementations and unsubscribes cleanly", () => {
  const seenA: unknown[] = [];
  const seenB: unknown[] = [];
  const unsubA = subscribeImplementationEvents(UUID_3, UUID_1, (ev) =>
    seenA.push(ev),
  );
  const unsubB = subscribeImplementationEvents(UUID_3, UUID_2, (ev) =>
    seenB.push(ev),
  );
  emitImplementationEvent(UUID_3, UUID_1, { type: "state", state: "running" });
  emitImplementationEvent(UUID_2, UUID_1, {
    type: "text",
    delta: "other organization",
  });
  unsubA();
  emitImplementationEvent(UUID_3, UUID_1, {
    type: "state",
    state: "cancelled",
  });
  unsubB();
  assert.equal(seenA.length, 1);
  assert.deepEqual(seenA[0], { type: "state", state: "running" });
  assert.equal(seenB.length, 0);
});

test("regression (Mai Code #6): streamImplementationEvents buffers terminal event emitted during DB read gap and cleans up on error", async () => {
  const implId = UUID_3;
  const sent: unknown[] = [];
  let ended = false;
  let resolveSnapshot!: (value: {
    state: string;
    current_phase: string;
    cycle_count: number;
  }) => void;
  const streamPromise = streamImplementationEvents({
    organizationId: UUID_3,
    authorize: async () => true,
    implementationId: implId,
    readSnapshot: () =>
      new Promise((resolve) => {
        resolveSnapshot = resolve;
      }),
    send: (payload) => sent.push(payload),
    end: () => {
      ended = true;
    },
    onClose: () => {
      throw new Error(
        "must not wait for live stream when terminal event occurred in gap",
      );
    },
  });

  // Emit a terminal state while readSnapshot() is still in flight.
  emitImplementationEvent(UUID_3, implId, { type: "stage", stage: "thinking" });
  emitImplementationEvent(UUID_3, implId, {
    type: "state",
    state: "ready_for_review",
  });
  emitImplementationEvent(UUID_3, implId, {
    type: "stage",
    stage: "after-terminal",
  });
  resolveSnapshot({
    state: "running",
    current_phase: "coder",
    cycle_count: 1,
  });

  await streamPromise;
  assert.equal(ended, true);
  assert.deepEqual(sent, [
    { type: "state", state: "running", phase: "coder", cycle: 1 },
    { type: "stage", stage: "thinking" },
    { type: "state", state: "ready_for_review" },
  ]);

  // Verify readSnapshot failure unsubscribes and does not leak a listener.
  const sentOnError: unknown[] = [];
  await assert.rejects(
    () =>
      streamImplementationEvents({
        organizationId: UUID_3,
        authorize: async () => true,
        implementationId: implId,
        readSnapshot: async () => {
          throw new Error("db-read-failed");
        },
        send: (payload) => sentOnError.push(payload),
        end: () => {
          sentOnError.push("ended");
        },
      }),
    /db-read-failed/,
  );
  assert.deepEqual(sentOnError, []);
});

test(
  "a live event received during authorization needs a fresh grant",
  { timeout: 3000 },
  async () => {
    const sent: unknown[] = [];
    let checks = 0;
    await streamImplementationEvents({
      organizationId: UUID_1,
      implementationId: UUID_2,
      readSnapshot: async () => ({
        state: "running",
        current_phase: "coder",
        cycle_count: 1,
      }),
      authorize: async () => {
        if (++checks === 1) {
          emitImplementationEvent(UUID_1, UUID_2, {
            type: "text",
            delta: "after check",
          });
          return true;
        }
        return false;
      },
      send: (value) => sent.push(value),
      onClose: () => () => undefined,
      end: () => undefined,
    });
    assert.equal(checks, 2);
    assert.deepEqual(sent, [
      { type: "state", state: "running", phase: "coder", cycle: 1 },
    ]);
  },
);

test("an overflowing stream fails closed while the initial snapshot is pending", async () => {
  let ended = 0;
  await streamImplementationEvents({
    organizationId: UUID_1,
    implementationId: UUID_2,
    readSnapshot: async () => {
      emitImplementationEvent(UUID_1, UUID_2, {
        type: "text",
        delta: "x".repeat(256 * 1024),
      });
      return { state: "running", current_phase: "coder", cycle_count: 1 };
    },
    authorize: async () => true,
    send: () => assert.fail("overflow leaked a partial response"),
    end: () => {
      ended++;
    },
  });
  assert.equal(ended, 1);
});

test("even first place in the implementation queue is indicative", () => {
  for (const [locale, expected] of [
    ["it", "Posizione indicativa 1"],
    ["en", "Approximate position 1"],
  ] as const) {
    assert.equal(
      implementationQueueLabel(1, (key, params) =>
        translateMessage(locale, key, params),
      ),
      expected,
    );
  }
});

test("timeline localizes agent, event and checkpoint outcomes without exposing codes", () => {
  const en = (key: string) => translateMessage("en", key);
  const cp = {
    id: "a",
    jobId: "j",
    seq: 1,
    cycle: 1,
    phase: "reviewer",
    status: "completed",
    createdAt: "2026-01-01T00:00:00Z",
    summary: "Revisione completata: changes_requested",
    payload: { verdict: "changes_requested" },
  } as const;
  assert.equal(timelineLabel("reviewer", en), "Reviewer");
  assert.equal(timelineLabel("correction_request", en), "Correction request");
  assert.equal(checkpointSummary(cp, en), "Changes requested.");
  assert.equal(checkpointMeta(cp, false, en).status, "success");
  const started = { ...cp, status: "started" } as const;
  assert.equal(checkpointMeta(started, true, en).label, "In progress");
  assert.equal(checkpointMeta(started, false, en).label, "Started");
  assert.equal(
    checkpointMeta({ ...cp, status: "failed" }, false, en).status,
    "error",
  );
  assert.equal(
    checkpointMeta({ ...cp, status: "aborted" }, false, en).label,
    "Cancelled",
  );
  assert.equal(
    checkpointMeta(
      {
        ...cp,
        phase: "verify",
        status: "aborted",
        summary: "Controllo Git disattivato.",
      },
      false,
      en,
    ).label,
    "Disabled",
  );
  assert.deepEqual(mergeTimelinePage([cp], [started]), [started]);
});

test("implementation settings and creation accept edited numeric fields and preserve zero on clearable retention", () => {
  for (const value of [0, "0", 3650, "3650"])
    assert.equal(parseImplementationLimit(value, 0, 3650), Number(value));
  for (const value of ["", " "])
    assert.equal(parseImplementationLimit(value, 1, 480), undefined);
  for (const value of [0, 1.5, 481, "invalid", NaN])
    assert.equal(parseImplementationLimit(value, 1, 480), "invalid");
});
