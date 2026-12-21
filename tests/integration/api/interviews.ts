import { verifyImplementationPreparation } from "./implementation-preparation";
import { decryptValue } from "../../../server/lib/encryption";
import {
  drainSessionCleanup,
  reconcileRuntimeSessions,
} from "../../../server/domains/interviews/runtime-sessions";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import type { APIRequestContext, APIResponse } from "@playwright/test";
import type { SavedInterview } from "../../../shared/schemas/saved-interviews";
import { verifyManualModel } from "./manual-model";
export async function verifyInterviews(
  db: pg.Pool,
  admin: APIRequestContext,
  member: APIRequestContext,
  anonymous: APIRequestContext,
  stale: APIRequestContext,
  memberId: string,
) {
  const json = async (r: APIResponse, status = 200) => {
    assert.equal(r.status(), status, await r.text());
    return r.json();
  };
  const client = await json(
    await admin.post("/api/clients", {
      data: { name: "Interview fixtures", description: "" },
    }),
    201,
  );
  const project = await json(
    await admin.post("/api/projects", {
      data: {
        clientId: client.id,
        name: "Interview fixtures",
        description: "",
      },
    }),
    201,
  );
  const root = `/api/projects/${project.id}`,
    base = `${root}/interviews`;
  for (const [actor, status] of [
    [anonymous, 401],
    [stale, 403],
    [member, 404],
  ] as const)
    assert.equal((await actor.get(base)).status(), status);
  assert.equal((await anonymous.get("/api/ai")).status(), 401);
  assert.equal((await stale.get("/api/ai")).status(), 403);
  const aiLogin = await json(
    await admin.post("/api/ai", {
      data: { action: "start", provider: "openai-codex" },
    }),
  );
  await json(
    await admin.post("/api/ai", { data: { action: "poll", id: aiLogin.id } }),
  );
  const aiMetadata = await json(await admin.get("/api/ai"));
  assert.ok(!JSON.stringify(aiMetadata).includes("fixture-only-key"));
  assert.ok(!JSON.stringify(aiMetadata).includes("fixture-refresh-secret"));
  const encrypted = (
    await db.query(
      "SELECT credential_encrypted FROM forgia_ai_connection WHERE provider='openai-codex'",
    )
  ).rows[0].credential_encrypted as Buffer;
  assert.ok(!encrypted.includes(Buffer.from("fixture-only-key")));
  const aiConnection = (await json(await admin.get("/api/ai"))).items.find(
    (item: { provider: string }) => item.provider === "openai-codex",
  );
  await json(
    await admin.post("/api/ai", {
      data: {
        action: "configure",
        provider: "openai-codex",
        instanceId: aiConnection.instanceId,
        revision: aiConnection.revision,
        model: "fixture-not-a-model",
        isDefault: true,
      },
    }),
  );
  assert.equal(
    (
      await admin.post("/api/ai", {
        data: { action: "start", provider: "google" },
      })
    ).status(),
    400,
  );
  assert.equal(
    (
      await admin.post("/api/ai", {
        data: {
          action: "configure",
          provider: "openai-codex",
          instanceId: aiConnection.instanceId,
          revision: aiConnection.revision,
          model: "fixture-not-a-model",
          isDefault: true,
        },
      })
    ).status(),
    409,
    "Stale model configuration is rejected",
  );
  let connectionId = "";
  let repositoryId = "",
    originalHead = "";
  const create = async (
    topic = "Fixture request",
    ticketId?: string,
    options: {
      useProjectKnowledge?: boolean;
      useOrganizationKnowledge?: boolean;
    } = {},
  ) =>
    json(
      await admin.post(base, {
        data: {
          connectionId,
          topic,
          ticketId,
          ...options,
        },
      }),
    ) as Promise<SavedInterview>;
  const command = async (
    row: SavedInterview,
    action: Record<string, unknown>,
    status = 200,
  ) =>
    json(
      await admin.post(`${base}/${row.id}`, {
        data: { revision: row.revision, ...action },
      }),
      status,
    ) as Promise<SavedInterview>;
  const get = async (row: SavedInterview) =>
    json(await admin.get(`${base}/${row.id}`)) as Promise<SavedInterview>;
  async function proposal(row: SavedInterview) {
    row = await command(row, { action: "check" });
    return command(row, {
      action: "turn",
      answer: "",
      acceptAvailableCopy: true,
    });
  }
  for (const provider of ["redmine", "gitlab", "github"]) {
    // Reset this test actor's synthetic rate counter between provider scenarios.
    await db.query("DELETE FROM forgia_rate_limit");
    const system = await json(
      await admin.post("/api/ticketing/systems", {
        data: {
          name: `Interview ${provider}`,
          provider,
          url: `https://git-fixture:9443/${provider}/interviews`,
        },
      }),
    );
    await json(
      await admin.post(`/api/ticketing/systems/${system.id}`, {
        data: { action: "credential", key: `fixture-${provider}-admin` },
      }),
    );
    const connection = await json(
      await admin.post(`${root}/ticketing`, {
        data: {
          systemId: system.id,
          externalProject:
            provider === "redmine"
              ? "7"
              : provider === "gitlab"
                ? "71"
                : "fixture/github-repo",
        },
      }),
    );
    connectionId = connection.id;
    if (!repositoryId) {
      await json(
        await admin.post(base, {
          data: {
            connectionId,
            topic: "No repository",
          },
        }),
        422,
      );
      const repo = await json(
        await admin.post(`${root}/repositories`, {
          data: {
            name: "Interview code",
            url: "https://git-fixture:9443/interview-api.git",
            visibility: "public",
            username: "",
            token: "",
            credentialMode: "temporary",
            referenceBranch: "main",
          },
        }),
      );
      repositoryId = repo.id;
      originalHead = (await json(await admin.get(`${root}/repositories`)))
        .items[0].headOid;
      const projectRow = await json(await admin.get(root));
      await json(
        await admin.post(`${root}/people/add`, {
          data: { revision: projectRow.revision, personId: memberId },
        }),
      );
      assert.equal((await member.get(base)).status(), 403);
      const adminRow = await json(await admin.get(root));
      await json(
        await admin.post(`${root}/admin`, {
          data: {
            revision: adminRow.accessRevision,
            personId: memberId,
            isProjectAdmin: true,
          },
        }),
      );
    }
    if (provider === "redmine") {
      await verifyImplementationPreparation(
        db,
        admin,
        project.id,
        connectionId,
        repositoryId,
      );
      const organizationDocument = await json(
        await admin.post("/api/admin/knowledge", {
          data: {
            title: "Runtime organization knowledge fixture",
            category: "conventions",
            content: "Organization knowledge fixture marker",
            enabled: true,
          },
        }),
        201,
      );
      let inherited = await create(
        "fixture-organization-knowledge",
        undefined,
        {
          useProjectKnowledge: false,
          useOrganizationKnowledge: true,
        },
      );
      assert.equal(inherited.useProjectKnowledge, false);
      assert.equal(inherited.useOrganizationKnowledge, true);
      inherited = await command(inherited, { action: "check" });
      inherited = await command(inherited, { action: "turn" });
      assert.equal(inherited.output?.reply.kind, "question");
      assert.equal(
        inherited.output?.reply.kind === "question"
          ? inherited.output.reply.question
          : "",
        "Organization knowledge inherited.",
      );
      let optedOut = await create(
        "fixture-organization-knowledge-opt-out",
        undefined,
        {
          useProjectKnowledge: false,
          useOrganizationKnowledge: false,
        },
      );
      assert.equal(optedOut.useOrganizationKnowledge, false);
      optedOut = await command(optedOut, { action: "check" });
      optedOut = await command(optedOut, { action: "turn" });
      assert.equal(optedOut.output?.reply.kind, "question");
      assert.equal(
        optedOut.output?.reply.kind === "question"
          ? optedOut.output.reply.question
          : "",
        "Quale comportamento è richiesto?",
      );
      await json(
        await admin.delete(`/api/admin/knowledge/${organizationDocument.id}`),
      );
      await command(inherited, { action: "delete" });
      await command(optedOut, { action: "delete" });
    }
    const orgPolicy = await json(await admin.get("/api/admin/ai-exclusions"));
    const frozenSettings = await json(
      await admin.put("/api/admin/ai-exclusions", {
        data: { revision: orgPolicy.revision, rules: ["/frozen-policy/"] },
      }),
    );
    let frozenInterview = await create("__snapshot_exclusions__");
    const frozenPolicy = (
      await db.query(
        "SELECT ai_exclusion_policy FROM forgia_interview WHERE id=$1",
        [frozenInterview.id],
      )
    ).rows[0].ai_exclusion_policy;
    const nextSettings = await json(
      await admin.put("/api/admin/ai-exclusions", {
        data: { revision: frozenSettings.revision, rules: ["/next-policy/"] },
      }),
    );
    assert.equal(
      (
        await admin.put("/api/admin/ai-exclusions", {
          data: { revision: frozenSettings.revision, rules: [] },
        })
      ).status(),
      409,
    );
    frozenInterview = await command(frozenInterview, { action: "check" });
    frozenInterview = await command(frozenInterview, { action: "turn" });
    assert.deepEqual(
      (
        await db.query(
          "SELECT ai_exclusion_policy FROM forgia_interview WHERE id=$1",
          [frozenInterview.id],
        )
      ).rows[0].ai_exclusion_policy,
      frozenPolicy,
    );
    assert.ok(frozenInterview.exclusions?.capturedAt);
    let nextInterview = await create("__next_exclusions__");
    nextInterview = await command(nextInterview, { action: "check" });
    nextInterview = await command(nextInterview, { action: "turn" });
    await command(frozenInterview, { action: "delete" });
    await command(nextInterview, { action: "delete" });
    await json(
      await admin.put("/api/admin/ai-exclusions", {
        data: { revision: nextSettings.revision, rules: orgPolicy.rules },
      }),
    );
    let row = await create();
    const orphanSession = randomUUID();
    const cleanupCalls: string[] = [];
    const rpc = async (path: string, method: "GET" | "POST") => {
      if (method === "GET")
        return Response.json({ ids: [row.id, orphanSession], next: "" });
      cleanupCalls.push(path);
      return Response.json({ ok: true });
    };
    const unavailableSchema = new pg.Pool({
      connectionString: db.options.connectionString,
      options: "-c search_path=missing_session_fixture",
      max: 1,
    });
    try {
      await assert.rejects(
        reconcileRuntimeSessions([db, unavailableSchema], rpc),
      );
    } finally {
      await unavailableSchema.end();
    }
    assert.deepEqual(
      cleanupCalls,
      [],
      "A failed organization lookup cannot authorize any session deletion",
    );
    await reconcileRuntimeSessions([db], rpc);
    assert.deepEqual(
      cleanupCalls,
      [`/sessions/${row.id}/prune`, `/release/${orphanSession}`],
      "Only absent sessions are released; known interviews retain their current epoch",
    );
    assert.equal(
      (await member.get(`${base}/${row.id}`)).status(),
      404,
      "Conversations are personal",
    );
    const personalList = (await json(await member.get(base))).items;
    assert.ok(!personalList.some((item: { id: string }) => item.id === row.id));
    const summaries = (await json(await admin.get(base))).items;
    assert.equal(
      summaries.find((item: { id: string }) => item.id === row.id)?.mode,
      "new",
    );
    assert.ok(
      summaries.every(
        (item: object) =>
          !("history" in item) &&
          !("output" in item) &&
          !("originalTicket" in item),
      ),
    );
    const company = await json(
      await admin.post("/api/companies", {
        data: { name: `Interview isolated ${provider}` },
      }),
      201,
    );
    const isolatedRules = await json(
      await admin.get("/api/admin/ai-exclusions", {
        headers: { "x-forgia-company": company.id },
      }),
    );
    assert.deepEqual(isolatedRules.rules, []);
    await json(
      await admin.put("/api/admin/ai-exclusions", {
        headers: { "x-forgia-company": company.id },
        data: { revision: isolatedRules.revision, rules: ["/tenant-only/"] },
      }),
    );
    assert.deepEqual(
      (await json(await admin.get("/api/admin/ai-exclusions"))).rules,
      orgPolicy.rules,
      "Organization policies remain isolated",
    );
    assert.equal(
      (
        await admin.get(`${base}/${row.id}`, {
          headers: { "x-forgia-company": company.id },
        })
      ).status(),
      404,
    );
    const foreignAi = await json(
      await admin.get("/api/ai", {
        headers: { "x-forgia-company": company.id },
      }),
    );
    assert.equal(foreignAi.items.length, 0);
    const pageUrl =
      base +
      "?connectionId=" +
      connectionId +
      "&states=ready,uncertain&pageSize=10&page=1";
    const mine = await json(await admin.get(pageUrl));
    assert.ok(mine.items.some((item: { id: string }) => item.id === row.id));
    assert.ok(mine.total <= mine.scopeTotal);
    assert.equal(
      (await json(await member.get(pageUrl))).items.some(
        (item: { id: string }) => item.id === row.id,
      ),
      false,
    );
    assert.equal(
      (await admin.get(pageUrl.replace("ready", "invalid"))).status(),
      400,
    );
    const scoped = await json(
      await admin.get(base + "?connectionId=" + connectionId),
    );
    assert.ok(
      scoped.items.every(
        (item: { connectionId: string }) => item.connectionId === connectionId,
      ),
    );
    assert.equal(
      (await admin.get(base + "?connectionId=invalid")).status(),
      400,
    );
    await command(row, { action: "turn", answer: "" }, 409);
    row = await command(row, { action: "check" });
    assert.ok(
      row.sourceCheck?.every((source) => source.freshness === "current"),
    );
    const oldRevision = row.revision;
    row = await command(row, {
      action: "turn",
      answer: "",
    });
    assert.equal(row.state, "question");
    assert.deepEqual(row.usage, {
      input: 100,
      output: 20,
      cacheRead: 30,
      cacheWrite: 10,
    });
    await json(
      await admin.post(`${base}/${row.id}`, {
        data: { action: "check", revision: oldRevision },
      }),
      409,
    );
    row = await get(row);
    assert.equal(row.output?.reply.kind, "question");
    const questionAt = row.output?.questionAt;
    assert.ok(questionAt && !Number.isNaN(Date.parse(questionAt)));
    row = await command(row, { action: "check" });
    row = await command(row, {
      action: "turn",
      answer: "All required methods",
    });
    assert.equal(row.state, "proposal");
    assert.deepEqual(row.usage, {
      input: 200,
      output: 40,
      cacheRead: 60,
      cacheWrite: 20,
    });
    assert.deepEqual((await get(row)).usage, row.usage);
    assert.equal(row.history.length, 1);
    assert.equal(row.history[0]?.answer, "All required methods");
    assert.equal(row.history[0]?.questionAt, questionAt);
    assert.ok(
      row.history[0]?.answerAt &&
        !Number.isNaN(Date.parse(row.history[0].answerAt)),
    );
    assert.equal(row.history[0]?.skillVersion, "f".repeat(64));
    await json(
      await member.post(`${base}/${row.id}`, {
        data: {
          action: "editAnswer",
          revision: row.revision,
          index: 0,
          answer: "Unauthorized",
        },
      }),
      404,
    );
    await command(
      row,
      { action: "editAnswer", index: 39, answer: "Invalid" },
      404,
    );
    const beforeEdit = row;
    row = await command(row, {
      action: "editAnswer",
      index: 0,
      answer: "Revised methods",
    });
    assert.equal(row.history[0]?.answer, "Revised methods");
    assert.equal(row.output?.contextDirty, true);
    await command(
      beforeEdit,
      { action: "editAnswer", index: 0, answer: "Stale edit" },
      409,
    );
    await command(row, { action: "publish", confirmed: true }, 409);
    await command(row, { action: "turn", answer: "ignored" }, 409);
    row = await command(row, { action: "check" });
    row = await command(row, {
      action: "turn",
      contextOnly: true,
      answer: "Additional detail",
    });
    assert.equal(row.state, "proposal");
    assert.equal(row.output?.contextDirty, undefined);
    assert.equal(row.history[1]?.kind, "note");
    assert.equal(row.history[1]?.answer, "Additional detail");
    await db.query(
      "UPDATE forgia_interview SET state='running',expires_at=now()-interval '1 second',draft_answer=$2,output=output || '{\"pendingContext\":true}'::jsonb WHERE id=$1",
      [row.id, "Recovered detail"],
    );
    row = await get(row);
    assert.equal(row.state, "proposal");
    assert.equal(row.output?.pendingContext, true);
    assert.equal(row.draftAnswer, "Recovered detail");
    await command(row, { action: "publish", confirmed: true }, 409);
    row = await command(row, { action: "check" });
    row = await command(row, {
      action: "turn",
      contextOnly: true,
      answer: row.draftAnswer,
    });
    assert.equal(row.history.at(-1)?.answer, "Recovered detail");
    // The added revision/retry scenarios consume the shared fixture rate budget.
    await db.query("DELETE FROM forgia_rate_limit");
    const stored = (
      await db.query(
        "SELECT row_to_json(i)::text AS value FROM forgia_interview i WHERE id=$1",
        [row.id],
      )
    ).rows[0].value;
    assert.ok(!stored.includes("fixture-only-key"));
    await json(
      await admin.post(`${base}/${row.id}`, {
        data: { action: "publish", revision: row.revision, confirmed: false },
      }),
      400,
    );
    const publishes = await Promise.all([
      admin.post(`${base}/${row.id}`, {
        data: { action: "publish", revision: row.revision, confirmed: true },
      }),
      admin.post(`${base}/${row.id}`, {
        data: { action: "publish", revision: row.revision, confirmed: true },
      }),
    ]);
    assert.deepEqual(publishes.map((result) => result.status()).sort(), [
      200,
      publishes.some((result) => result.status() === 404) ? 404 : 409,
    ]);
    row = await publishes.find((result) => result.status() === 200)!.json();
    await json(await admin.get(`${base}/${row.id}`), 404);
    assert.equal(row.state, "published");
    assert.ok(
      row.publishedTicket?.description?.includes(
        "- [ ] Fixture acceptance criterion",
      ),
    );
    await command(row, { action: "publish", confirmed: true }, 404);
    let existing = await create("", "1");
    assert.equal(
      (await json(await admin.get(base))).items.find(
        (item: { id: string }) => item.id === existing.id,
      )?.mode,
      "existing",
    );
    assert.equal(
      existing.originalTicket?.description,
      "Original fixture description",
    );
    existing = await command(existing, { action: "check" });
    existing = await command(existing, {
      action: "turn",
      answer: "",
    });
    existing = await command(existing, { action: "check" });
    existing = await command(existing, {
      action: "turn",
      answer: "Keep original behavior",
    });
    existing = await command(existing, {
      action: "proposal",
      proposal: {
        title: "Updated fixture",
        description: "Original fixture description with clarification",
        criteria: ["Preserve existing behavior"],
      },
    });
    const conflicting = await create("", "1");
    existing = await command(existing, { action: "publish", confirmed: true });
    assert.equal(existing.state, "published");
    assert.equal(existing.publishedTicket?.id, "1");
    if (provider === "gitlab")
      assert.equal(existing.publishedTicket?.lockVersion, 1);
    let conflict = await command(conflicting, { action: "check" });
    conflict = await command(conflict, {
      action: "turn",
      answer: "",
    });
    conflict = await command(conflict, { action: "check" });
    conflict = await command(conflict, {
      action: "turn",
      answer: "Another clarification",
    });
    await command(conflict, { action: "publish", confirmed: true }, 409);
    assert.equal((await get(conflict)).state, "proposal");
    if (provider === "redmine") {
      await db.query("DELETE FROM forgia_rate_limit");
      let attachments = await proposal(await create("__clear__"));
      const requestId = randomUUID();
      const beforeUpload = attachments.revision;
      const uploaded = await json(
        await admin.post(`${base}/${attachments.id}/attachments`, {
          multipart: {
            revision: String(beforeUpload),
            requestId,
            file: {
              name: "spec.txt",
              mimeType: "text/plain",
              buffer: Buffer.from("additional specification"),
            },
          },
        }),
      );
      const repeated = await json(
        await admin.post(`${base}/${attachments.id}/attachments`, {
          multipart: {
            revision: String(beforeUpload),
            requestId,
            file: {
              name: "spec.txt",
              mimeType: "text/plain",
              buffer: Buffer.from("additional specification"),
            },
          },
        }),
      );
      assert.equal(
        (
          await member.post(`${base}/${attachments.id}/attachments`, {
            multipart: {
              revision: String(beforeUpload),
              requestId,
              file: {
                name: "spec.txt",
                mimeType: "text/plain",
                buffer: Buffer.from("additional specification"),
              },
            },
          })
        ).status(),
        404,
        "Idempotent replay still checks the current actor and resource scope",
      );
      assert.equal(
        repeated.revision,
        uploaded.revision,
        "A lost upload response can be replayed without another write",
      );
      assert.equal(repeated.attachments.length, 1);
      attachments = await get(attachments);
      const filePath = `${base}/${attachments.id}/attachments/${requestId}`;
      const download = await admin.get(filePath);
      assert.equal(download.status(), 200);
      assert.deepEqual(
        await download.body(),
        Buffer.from("additional specification"),
      );
      assert.match(
        download.headers()["content-type"]!,
        /^text\/plain; charset=utf-8/i,
      );
      assert.match(download.headers()["cache-control"]!, /no-store/);
      assert.equal(download.headers()["x-content-type-options"], "nosniff");
      assert.match(download.headers()["content-security-policy"]!, /sandbox/);
      for (const [actor, status] of [
        [anonymous, 401],
        [stale, 403],
        [member, 404],
      ] as const) {
        const denied = await actor.get(filePath);
        assert.equal(denied.status(), status);
        assert.ok(!(await denied.text()).includes("additional specification"));
      }
      for (const path of [
        filePath.replace(requestId, "invalid"),
        filePath.replace(attachments.id, conflict.id),
      ])
        assert.equal((await admin.get(path)).status(), 404);
      assert.equal(attachments.output?.contextDirty, true);
      await command(attachments, { action: "publish", confirmed: true }, 409);
      attachments = await command(attachments, { action: "check" });
      attachments = await command(attachments, {
        action: "turn",
        contextOnly: true,
        answer: "",
        acceptAvailableCopy: true,
      });
      assert.equal(attachments.output?.contextDirty, undefined);
      assert.ok(
        attachments.history.some((entry) =>
          entry.attachments?.some((item) => item.id === requestId),
        ),
      );
      await json(
        await admin.delete(
          `${base}/${attachments.id}/attachments/${requestId}?revision=${attachments.revision}`,
        ),
      );
      attachments = await get(attachments);
      assert.equal((await admin.get(filePath)).status(), 404);
      assert.equal(
        attachments.output?.contextDirty,
        true,
        "Removing an analyzed attachment also invalidates the proposal",
      );
      await command(attachments, { action: "publish", confirmed: true }, 409);
      attachments = await command(attachments, { action: "check" });
      attachments = await command(attachments, {
        action: "turn",
        contextOnly: true,
        answer: "",
        acceptAvailableCopy: true,
      });
      assert.equal(attachments.state, "proposal");

      await db.query("DELETE FROM forgia_rate_limit");
      let partial = await proposal(await create("__clear__"));
      const parent = {
        title: "Durable review parent",
        description: "Synthetic scope",
        criteria: ["Preserve checkpoints"],
      };
      partial = await command(partial, {
        action: "proposal",
        proposal: {
          ...parent,
          additionalTickets: [
            {
              title: "__write_reject__",
              description: "Synthetic child",
              criteria: ["One"],
            },
          ],
        },
      });
      await command(partial, { action: "publish", confirmed: true }, 422);
      partial = await get(partial);
      assert.equal(partial.state, "proposal");
      assert.equal(
        partial.output?.publishedTickets?.length,
        1,
        "The successful parent is durably checkpointed even when the child is rejected",
      );
      const parentId = partial.output!.publishedTickets![0]!.id;
      assert.equal(partial.output?.pendingPublication, undefined);
      await command(
        partial,
        {
          action: "proposal",
          proposal: {
            ...parent,
            title: "Tampered parent",
            additionalTickets: [
              { title: "Child", description: "Details", criteria: ["One"] },
            ],
          },
        },
        409,
      );
      await command(
        partial,
        {
          action: "model",
          ai: {
            provider: "openai-codex",
            model: "fixture-not-a-model",
            instanceId: aiConnection.instanceId,
            revision: aiConnection.revision + 1,
          },
        },
        409,
      );
      partial = await command(partial, {
        action: "proposal",
        proposal: {
          ...parent,
          additionalTickets: [
            {
              title: "__write_unknown__",
              description: "Synthetic child",
              criteria: ["One"],
            },
          ],
        },
      });
      await command(partial, { action: "publish", confirmed: true }, 409);
      partial = await get(partial);
      assert.equal(partial.output?.pendingPublication, 1);
      assert.equal(partial.output?.publishedTickets?.[0]?.id, parentId);
      // Simulate process loss with the committed marker and prefix, then lease recovery.
      await db.query(
        "UPDATE forgia_interview SET state='publishing',execution_id=$2,expires_at=now()-interval '1 second' WHERE id=$1",
        [partial.id, randomUUID()],
      );
      partial = await get(partial);
      assert.equal(partial.state, "uncertain");
      await command(
        partial,
        { action: "publish", confirmed: true, retry: true },
        409,
      );
      await command(
        partial,
        {
          action: "publish",
          confirmed: true,
          retry: true,
          reconciliation: { ticketId: parentId },
        },
        409,
      );
      partial = await get(partial);
      // This fixture allocates sequential IDs; the rejected child did not allocate one.
      const childId = String(Number(parentId) + 1);
      const recovered = await command(partial, {
        action: "publish",
        confirmed: true,
        retry: true,
        reconciliation: { ticketId: childId },
      });
      assert.equal(recovered.state, "published");
      assert.deepEqual(
        recovered.output?.publishedTickets?.map((item) => item.id),
        [parentId, childId],
      );
      await db.query("DELETE FROM forgia_rate_limit");
      await db.query(
        "UPDATE forgia_repository SET head_oid=$2,revision=revision+1 WHERE id=$1",
        [repositoryId, "1".repeat(40)],
      );
      let outdated = await create("__clear__");
      outdated = await command(outdated, { action: "check" });
      assert.equal(outdated.sourceCheck?.[0]?.freshness, "stale");
      await command(outdated, { action: "turn", answer: "" }, 409);
      outdated = await command(outdated, {
        action: "turn",
        answer: "",
        acceptAvailableCopy: true,
      });
      assert.equal(outdated.state, "proposal");
      await db.query(
        "UPDATE forgia_repository SET head_oid=$2,revision=revision+1 WHERE id=$1",
        [repositoryId, originalHead],
      );
      let failure = await proposal(await create("__clear__"));
      failure = await command(failure, {
        action: "proposal",
        proposal: {
          title: "__write_reject__",
          description: "Rejected fixture",
          criteria: ["One"],
        },
      });
      await command(failure, { action: "publish", confirmed: true }, 422);
      failure = await get(failure);
      assert.equal(failure.state, "proposal");
      failure = await command(failure, {
        action: "proposal",
        proposal: {
          title: "__write_unknown__",
          description: "Unknown fixture",
          criteria: ["One"],
        },
      });
      await command(failure, { action: "publish", confirmed: true }, 409);
      failure = await get(failure);
      assert.equal(failure.state, "uncertain");
      let publicationDiagnostics: {
        outcome: string;
        reason: string;
        provider: string;
      }[] = [];
      for (let attempt = 0; attempt < 50; attempt++) {
        publicationDiagnostics = (
          await db.query(
            "SELECT details_encrypted,organization_id FROM public.forgia_diagnostic WHERE reference_id=$1 AND event='interview-publication-failed' ORDER BY id",
            [failure.id],
          )
        ).rows.map((row) =>
          JSON.parse(
            decryptValue(
              row.details_encrypted,
              "diagnostic",
              row.organization_id || "installation",
            ),
          ),
        );
        if (publicationDiagnostics.length >= 2) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.deepEqual(
        publicationDiagnostics.map((item) => item.outcome),
        ["rejected", "uncertain"],
      );
      assert.ok(
        publicationDiagnostics.every((item) => item.provider === "redmine"),
      );
      assert.equal(publicationDiagnostics[0]?.reason, "http-response");
      assert.ok(
        ["connection", "unknown"].includes(
          publicationDiagnostics[1]?.reason ?? "",
        ),
      );
      await command(failure, { action: "publish", confirmed: true }, 409);
      await db.query("DELETE FROM forgia_rate_limit");
      let changed = await create("__runtime_slow__");
      changed = await command(changed, { action: "check" });
      const changing = admin.post(`${base}/${changed.id}`, {
        data: {
          action: "turn",
          revision: changed.revision,
          answer: "",
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 150));
      await db.query(
        "UPDATE forgia_repository SET revision=revision+1 WHERE id=$1",
        [repositoryId],
      );
      await json(await changing, 409);
      assert.equal(
        (await get(changed)).state,
        "ready",
        "A changed source rejects the late answer",
      );
      await json(
        await member.post(`/api/ticketing/systems/${system.id}`, {
          data: { action: "credential", key: "fixture-redmine-member" },
        }),
      );
      await verifyManualModel(member, base, connectionId);
      const memberLogin = await json(
        await member.post("/api/ai", {
          data: { action: "start", provider: "openai-codex" },
        }),
      );
      await json(
        await member.post("/api/ai", {
          data: { action: "poll", id: memberLogin.id },
        }),
      );
      const memberAi = (await json(await member.get("/api/ai"))).items[0];
      await json(
        await member.post("/api/ai", {
          data: {
            action: "configure",
            provider: memberAi.provider,
            instanceId: memberAi.instanceId,
            revision: memberAi.revision,
            model: "fixture-not-a-model",
            isDefault: true,
          },
        }),
      );
      const pendingAi = await json(
        await admin.post("/api/ai", {
          data: { action: "start", provider: "anthropic" },
        }),
      );
      assert.equal(
        (
          await member.post("/api/ai", {
            data: { action: "poll", id: pendingAi.id },
          })
        ).status(),
        404,
        "OAuth sessions belong to their author",
      );
      await json(
        await admin.post("/api/ai", {
          data: { action: "cancel", id: pendingAi.id },
        }),
      );
      let invalidChoice = await create("Check model validation");
      invalidChoice = await command(invalidChoice, { action: "check" });
      const availableAi = (await json(await admin.get("/api/ai"))).items.find(
        (item: { provider: string }) => item.provider === "openai-codex",
      );
      await json(
        await admin.post(`${base}/${invalidChoice.id}`, {
          data: {
            action: "turn",
            revision: invalidChoice.revision,
            ai: {
              provider: availableAi.provider,
              model: "unavailable-model",
              instanceId: availableAi.instanceId,
              revision: availableAi.revision,
            },
          },
        }),
        400,
      );
      assert.equal((await get(invalidChoice)).state, "ready");
      const selection = {
        provider: availableAi.provider,
        model: "fixture-alternative",
        instanceId: availableAi.instanceId,
        revision: availableAi.revision,
      };
      await json(
        await member.post(`${base}/${invalidChoice.id}`, {
          data: { action: "delete", revision: invalidChoice.revision },
        }),
        404,
      );
      await json(
        await admin.post(`${base}/${invalidChoice.id}`, {
          data: {
            action: "model",
            revision: invalidChoice.revision,
            ai: { ...selection, revision: selection.revision + 1 },
          },
        }),
        409,
      );
      invalidChoice = await command(invalidChoice, {
        action: "model",
        ai: selection,
      });
      assert.equal(invalidChoice.model, "fixture-alternative");
      const beforeAi = (await json(await admin.get("/api/ai"))).items.find(
        (item: { provider: string }) => item.provider === selection.provider,
      );
      assert.equal(
        beforeAi.model,
        availableAi.model,
        "Per-interview model preserves default",
      );
      invalidChoice = await command(invalidChoice, {
        action: "turn",
        answer: "",
      });
      invalidChoice = await command(invalidChoice, {
        action: "model",
        ai: { ...selection, model: availableAi.model },
      });
      assert.equal(invalidChoice.model, availableAi.model);
      await db.query(
        "UPDATE forgia_interview SET draft_answer=$2 WHERE id=$1",
        [invalidChoice.id, "A previously submitted answer"],
      );
      invalidChoice = await get(invalidChoice);
      invalidChoice = await command(invalidChoice, { action: "check" });
      invalidChoice = await command(invalidChoice, {
        action: "turn",
        contextOnly: true,
        answer: "A detail before answering",
      });
      assert.equal(
        invalidChoice.history[0]?.answer,
        "A previously submitted answer",
      );
      assert.equal(invalidChoice.history[1]?.kind, "note");
      assert.equal(
        invalidChoice.history[1]?.answer,
        "A detail before answering",
      );
      await command(
        invalidChoice,
        { action: "delete", revision: invalidChoice.revision - 1 },
        409,
      );
      assert.equal(
        (
          await db.query(
            "SELECT 1 FROM forgia_interview_session_cleanup WHERE interview_id=$1",
            [invalidChoice.id],
          )
        ).rowCount,
        0,
      );
      await command(invalidChoice, { action: "delete" });
      await json(await admin.get(`${base}/${invalidChoice.id}`), 404);
      assert.equal(
        (
          await db.query(
            "SELECT 1 FROM forgia_interview_session_cleanup WHERE interview_id=$1",
            [invalidChoice.id],
          )
        ).rowCount,
        1,
      );
      await drainSessionCleanup(db, async (id) => id !== invalidChoice.id);
      assert.equal(
        (
          await db.query(
            "SELECT 1 FROM forgia_interview_session_cleanup WHERE interview_id=$1 AND next_attempt_at>now()",
            [invalidChoice.id],
          )
        ).rowCount,
        1,
        "A failed release remains durable and is deferred",
      );
      await db.query(
        "UPDATE forgia_interview_session_cleanup SET next_attempt_at=now() WHERE interview_id=$1",
        [invalidChoice.id],
      );
      await drainSessionCleanup(db, async () => true);
      assert.equal(
        (
          await db.query(
            "SELECT 1 FROM forgia_interview_session_cleanup WHERE interview_id=$1",
            [invalidChoice.id],
          )
        ).rowCount,
        0,
        "A confirmed release clears the checkpoint",
      );
      let changedAi = await create("__runtime_slow__");
      changedAi = await command(changedAi, { action: "check" });
      const changingAi = admin.post(`${base}/${changedAi.id}`, {
        data: { action: "turn", revision: changedAi.revision, answer: "" },
      });
      await new Promise((resolve) => setTimeout(resolve, 150));
      const selectedAi = (await json(await admin.get("/api/ai"))).items.find(
        (item: { provider: string }) => item.provider === "openai-codex",
      );
      await json(
        await admin.post("/api/ai", {
          data: {
            action: "configure",
            provider: selectedAi.provider,
            instanceId: selectedAi.instanceId,
            revision: selectedAi.revision,
            model: selectedAi.model,
            isDefault: true,
          },
        }),
      );
      await json(await changingAi, 409);
      assert.equal(
        (await get(changedAi)).state,
        "ready",
        "A changed AI connection rejects the late answer",
      );
      let personal = await json(
        await member.post(base, {
          data: {
            connectionId,
            topic: "__runtime_slow__",
          },
        }),
      );
      personal = await json(
        await member.post(`${base}/${personal.id}`, {
          data: { action: "check", revision: personal.revision },
        }),
      );
      const revoked = member.post(`${base}/${personal.id}`, {
        data: {
          action: "turn",
          revision: personal.revision,
          answer: "",
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 150));
      let projectAccess = await json(await admin.get(root));
      await json(
        await admin.post(`${root}/admin`, {
          data: {
            revision: projectAccess.accessRevision,
            personId: memberId,
            isProjectAdmin: false,
          },
        }),
      );
      await json(await revoked, 403);
      projectAccess = await json(await admin.get(root));
      await json(
        await admin.post(`${root}/admin`, {
          data: {
            revision: projectAccess.accessRevision,
            personId: memberId,
            isProjectAdmin: true,
          },
        }),
      );
      let crashed = await create();
      await db.query(
        "UPDATE forgia_interview SET state='running',expires_at=now()-interval '1 second',draft_answer='Saved answer' WHERE id=$1",
        [crashed.id],
      );
      crashed = await get(crashed);
      assert.equal(crashed.state, "ready");
      assert.equal(crashed.draftAnswer, "Saved answer");
      await db.query(
        "UPDATE forgia_interview SET state='publishing',expires_at=now()-interval '1 second' WHERE id=$1",
        [crashed.id],
      );
      assert.equal((await get(crashed)).state, "uncertain");
      // Same user + same OAuth provider can run concurrent checks and turns on distinct interviews of the same project.
      const [parallelA, parallelB] = await Promise.all([
        command(await create("__runtime_slow__"), { action: "check" }),
        command(await create("__runtime_slow__"), { action: "check" }),
      ]);
      const turnA = admin.post(`${base}/${parallelA.id}`, {
        data: { action: "turn", revision: parallelA.revision, answer: "" },
      });
      const turnB = admin.post(`${base}/${parallelB.id}`, {
        data: { action: "turn", revision: parallelB.revision, answer: "" },
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      const repoRecord = (await json(await admin.get(`${root}/repositories`)))
        .items[0];
      assert.equal(
        (
          await admin.post(`${root}/repositories/${repoRecord.id}/sync`, {
            data: { revision: repoRecord.revision, token: "" },
          })
        ).status(),
        409,
        "Repository sync cannot replace checkout while an interview is running",
      );
      const [resA, resB] = await Promise.all([turnA, turnB]);
      assert.equal(resA.status(), 200, await resA.text());
      assert.equal(resB.status(), 200, await resB.text());
      // Same user + two distinct interviews on the same existing ticketId cannot run simultaneously.
      let ticketInterviewA = await create("", "1");
      await db.query("UPDATE forgia_interview SET topic=$2 WHERE id=$1", [
        ticketInterviewA.id,
        "__runtime_slow__",
      ]);
      ticketInterviewA = await command(ticketInterviewA, { action: "check" });
      const ticketInterviewB = await command(await create("", "1"), {
        action: "check",
      });
      const ticketTurnA = admin.post(`${base}/${ticketInterviewA.id}`, {
        data: {
          action: "turn",
          revision: ticketInterviewA.revision,
          answer: "",
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 150));
      await json(
        await admin.post(`${base}/${ticketInterviewB.id}`, {
          data: {
            action: "turn",
            revision: ticketInterviewB.revision,
            answer: "",
          },
        }),
        409,
      );
      await json(await ticketTurnA, 200);
      await json(
        await admin.post(`${base}/${ticketInterviewB.id}`, {
          data: {
            action: "turn",
            revision: ticketInterviewB.revision,
            answer: "",
          },
        }),
        200,
      );
      let proposeInterview = await command(await create("Ready to propose"), {
        action: "check",
      });
      proposeInterview = await command(proposeInterview, {
        action: "turn",
        answer: "",
      });
      assert.equal(proposeInterview.state, "question");
      for (const [actor, status] of [
        [anonymous, 401],
        [stale, 403],
        [member, 404],
      ] as const)
        assert.equal(
          (await actor.get(`${base}/${proposeInterview.id}/stream`)).status(),
          status,
        );
      const streamIdle = await admin.get(
        `${base}/${proposeInterview.id}/stream`,
      );
      assert.equal(streamIdle.status(), 200);
      assert.match(await streamIdle.text(), /"type":"done"/);
      proposeInterview = await command(proposeInterview, { action: "check" });
      proposeInterview = await command(proposeInterview, {
        action: "propose",
      });
      assert.equal(proposeInterview.state, "proposal");
      assert.equal(proposeInterview.output?.reply.kind, "proposal");
    }
  }
  const audit = (
    await db.query(
      "SELECT details::text FROM forgia_audit WHERE action LIKE 'project.interview.%'",
    )
  ).rows;
  assert.ok(
    audit.every(
      (row) =>
        !row.details.includes("fixture-only-key") &&
        !row.details.includes("clarification"),
    ),
  );
}
