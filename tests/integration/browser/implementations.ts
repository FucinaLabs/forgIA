import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import type pg from "pg";

export async function verifyImplementationsBrowser(
  page: Page,
  base: string,
  db: pg.Pool,
) {
  const api = page.context().request;
  const headers = { origin: base };
  const identity = (await (await api.get(`${base}/api/identity`)).json()) as {
    user: { id: string };
  };
  const ownerId = identity.user.id;

  const clientResp = await api.post(`${base}/api/clients`, {
    headers,
    data: { name: "Impl Browser Client", description: "" },
  });
  assert.equal(clientResp.status(), 201, await clientResp.text());
  const client = (await clientResp.json()) as { id: string };
  try {
    const projectResp = await api.post(`${base}/api/projects`, {
      headers,
      data: {
        clientId: client.id,
        name: "Impl Browser Project",
        description: "",
      },
    });
    assert.equal(projectResp.status(), 201, await projectResp.text());
    const project = (await projectResp.json()) as { id: string };

    const implA = randomUUID();
    const implB = randomUUID();
    const policy = JSON.stringify({
      version: 1,
      capturedAt: null,
      repositories: [],
    });
    const insertImpl = async (
      id: string,
      ticketId: string,
      title: string,
      state: string,
    ) => {
      await db.query(
        `INSERT INTO forgia_implementation(
           id, project_id, owner_id, connection_id, connection_revision, system_revision,
           external_ticket_id, ticket_snapshot, branch_name, state, revision, current_phase,
           cycle_count, max_review_cycles, timeout_ms,
           workspace_retention_days, artifact_retention_pushed_days, artifact_retention_unpushed_days,
           default_provider, default_model, role_models, ai_exclusion_policy, workspace_status
         ) VALUES (
           $1, $2, $3, NULL, 0, 0,
           $4, $5::jsonb, $6, $7, 0, 'awaiting_user',
           0, 3, 120000,
           0, 0, 0,
           'openai', 'gpt-test', '{}'::jsonb, $8::jsonb, 'active'
         )`,
        [
          id,
          project.id,
          ownerId,
          ticketId,
          JSON.stringify({
            id: ticketId,
            title,
            description: "",
            status: "open",
            url: null,
            labels: [],
            metadata: {},
          }),
          `forgia/ui-${id.slice(0, 8)}`,
          state,
          policy,
        ],
      );
    };

    await insertImpl(implA, "UI-1", "Paginazione lunga", "cancelled");
    await insertImpl(implB, "UI-2", "Seconda implementazione", "paused");
    // Both targets are outside the first page. Search must include older rows.
    for (let n = 0; n < 20; n++)
      await insertImpl(randomUUID(), `NEW-${n}`, `Recent ${n}`, "pushed");
    const baseCommit = "a".repeat(40);
    const tree = "b".repeat(40);
    const diffDigest = "c".repeat(64);
    await db.query(
      `INSERT INTO forgia_implementation_repo (id, implementation_id, repository_name, repository_revision, base_branch, base_commit, diff_stats)
       VALUES (gen_random_uuid(), $1, 'Detached repository', 0, 'main', $2, $3::jsonb)`,
      [
        implB,
        baseCommit,
        JSON.stringify({
          reviewTree: tree,
          diffDigest,
          filesChanged: 1,
          insertions: 1,
          deletions: 0,
          files: [],
          truncated: false,
          patchCheck: {
            kind: "git-diff-check",
            mode: "required",
            status: "failed",
            jobId: randomUUID(),
            repositoryId: randomUUID(),
            baseCommit,
            tree,
            diffDigest,
            startedAt: new Date().toISOString(),
            durationMs: 5,
            exitCode: 2,
          },
        }),
      ],
    );

    // Seed 505 messages on implA so default limit=500 hides seq 1..5 behind "Carica messaggi precedenti".
    await db.query(
      `INSERT INTO forgia_implementation_message(id, implementation_id, seq, role, cycle, kind, content, metadata)
       SELECT gen_random_uuid(), $1, gs, 'system', 0, 'status', 'ui-a-msg-' || gs, '{}'::jsonb
       FROM generate_series(1, 505) AS gs`,
      [implA],
    );
    await db.query(
      `INSERT INTO forgia_implementation_message(id, implementation_id, seq, role, cycle, kind, content, metadata)
       VALUES (gen_random_uuid(), $1, 1, 'system', 0, 'status', 'ui-b-msg-1', '{}'::jsonb),
              (gen_random_uuid(), $1, 2, 'system', 0, 'status', 'ui-b-msg-2', '{}'::jsonb)`,
      [implB],
    );

    await db.query(
      `INSERT INTO forgia_implementation_checkpoint
       (id, implementation_id, job_id, seq, cycle, phase, status, summary, payload, created_at)
       SELECT gen_random_uuid(), $1, $2, n, 1,
         CASE n WHEN 501 THEN 'reviewer' ELSE 'planner' END,
         CASE n WHEN 1 THEN 'aborted' WHEN 500 THEN 'failed' WHEN 501 THEN 'completed' ELSE 'started' END,
         CASE n WHEN 501 THEN 'Revisione completata: changes_requested' ELSE '' END,
         CASE n WHEN 501 THEN '{"verdict":"changes_requested"}' ELSE '{}' END::jsonb,
         now() + n * interval '1 millisecond'
       FROM generate_series(1,501) n`,
      [implA, randomUUID()],
    );

    await page.goto(`${base}/projects/${project.id}#implementations`);
    const search = page.getByLabel("Cerca nella tabella", { exact: true });
    await expect(
      page.getByRole("button", { name: /NEW-19 · Recent 19/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /UI-1 · Paginazione lunga/ }),
    ).toHaveCount(0);
    const older = page.getByRole("button", {
      name: /UI-1 · Paginazione lunga/,
    });
    const second = page.getByRole("button", {
      name: /UI-2 · Seconda implementazione/,
    });
    const footer = page.locator(".app-table-footer");
    await expect(footer).toContainText("Totale: 22");
    await footer.getByRole("button", { name: "Pagina seguente" }).click();
    await expect(older).toBeVisible();
    await expect(second).toBeVisible();
    const filter = page.getByLabel("Stato", { exact: true });
    const toggle = async (name: string) => {
      await filter.click();
      await page.getByRole("option", { name, exact: true }).click();
      await page.keyboard.press("Escape");
    };
    await toggle("Annullata");
    await expect(second).toHaveCount(0);
    await expect(older).toBeVisible();
    await toggle("In pausa");
    await expect(second).toBeVisible();
    await expect(older).toBeVisible();
    await search.fill("Recent");
    await expect(
      page.getByText("Nessun risultato.", { exact: true }),
    ).toBeVisible();
    await expect(older).toHaveCount(0);
    await expect(second).toHaveCount(0);
    await expect(page.getByRole("button", { name: /NEW-/ })).toHaveCount(0);
    await toggle("In pausa");
    await toggle("Annullata");
    await expect(page.getByRole("button", { name: /NEW-/ })).toHaveCount(20);
    await search.fill("Paginazione lunga");
    await page
      .getByRole("button", { name: /UI-1 · Paginazione lunga/ })
      .click();

    await expect(page.getByText("ui-a-msg-505", { exact: true })).toBeVisible();
    await expect(page.getByText("ui-a-msg-1", { exact: true })).toHaveCount(0);

    const olderChecks = page.getByRole("button", {
      name: "Carica checkpoint precedenti",
    });
    const aborted = page.getByText("Pianificatore · Annullata", {
      exact: true,
    });
    await expect(aborted).toHaveCount(0);
    await expect(
      page.getByText("Sistema · Stato", { exact: true }).first(),
    ).toBeVisible();
    await expect(
      page.getByText("Pianificatore · Fallita", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Revisore · Completata", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Correzioni richieste.", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/changes_requested/)).toHaveCount(0);
    await olderChecks.click();
    await expect(aborted).toHaveCount(1);
    await expect(olderChecks).toHaveCount(0);
    await expect(page.getByText("ui-a-msg-1", { exact: true })).toHaveCount(0);
    const events = page.getByRole("article").filter({
      hasText: /ui-a-msg-505|Pianificatore · Annullata|Correzioni richieste\./,
    });
    await expect(events).toHaveText([
      /ui-a-msg-505/,
      /Pianificatore · Annullata/,
      /Correzioni richieste/,
    ]);

    const loadOlder = page.getByRole("button", {
      name: "Carica messaggi precedenti",
    });
    await expect(loadOlder).toBeVisible();
    await loadOlder.click();

    await expect(page.getByText("ui-a-msg-1", { exact: true })).toHaveCount(1);
    await expect(page.getByText("ui-a-msg-505", { exact: true })).toHaveCount(
      1,
    );
    await expect(loadOlder).toHaveCount(0);

    // Switch to implB and confirm state resets (no stale messages or pagination button from implA).
    await page
      .getByRole("button", { name: "Torna alle implementazioni" })
      .click();
    await search.fill("Seconda implementazione");
    await page
      .getByRole("button", { name: /UI-2 · Seconda implementazione/ })
      .click();

    await expect(page.getByText("ui-b-msg-2", { exact: true })).toBeVisible();
    await expect(
      page.getByText("Controllo patch Git fallito", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("ui-a-msg-505", { exact: true })).toHaveCount(
      0,
    );
    await expect(page.getByText("ui-a-msg-1", { exact: true })).toHaveCount(0);
    await expect(loadOlder).toHaveCount(0);

    const queueId = randomUUID();
    await insertImpl(queueId, "UI-3", "Ordine di avvio", "paused");
    await expect(aborted).toHaveCount(0);
    await expect(olderChecks).toHaveCount(0);
    // Freeze first place without racing the scheduler or starting a real job.
    const endpoint = new URL(
      `/api/projects/${project.id}/implementations`,
      base,
    );
    const matchesQueue = (url: URL) =>
      (url.pathname === endpoint.pathname &&
        url.searchParams.get("q") === "UI-3") ||
      url.pathname === `${endpoint.pathname}/${queueId}`;
    const queued = {
      state: "queued",
      activeJob: {
        id: randomUUID(),
        state: "queued",
        queuePosition: 1,
        queueLength: 2,
      },
    };
    const [listResponse, detailResponse] = await Promise.all([
      api.get(`${endpoint}?q=UI-3`, { headers }),
      api.get(`${endpoint}/${queueId}`, { headers }),
    ]);
    assert.equal(listResponse.status(), 200);
    assert.equal(detailResponse.status(), 200);
    const list = await listResponse.json();
    const detail = await detailResponse.json();
    assert.equal(list.items[0].id, queueId);
    Object.assign(list.items[0], queued, {
      currentPhase: "prepare",
      preparedRepositories: 0,
      repositoryCount: 2,
    });
    Object.assign(detail, queued, {
      currentPhase: "prepare",
      preparedRepositories: 0,
    });
    await page.route(matchesQueue, (route) =>
      route.fulfill({
        json:
          new URL(route.request().url()).pathname === endpoint.pathname
            ? list
            : detail,
      }),
    );
    try {
      await page
        .getByRole("button", { name: "Torna alle implementazioni" })
        .click();
      await search.fill("UI-3");
      const row = page.getByRole("row").filter({ hasText: "Ordine di avvio" });
      await expect(row).toContainText("Posizione indicativa 1");
      await expect(row).toContainText("Preparazione");
      await row.getByRole("button", { name: /UI-3 · Ordine di avvio/ }).click();
      await expect(
        page.getByText(
          "Posizione indicativa 1. La posizione segue priorità e data di inserimento. Carico, quote e rinvii possono cambiare l’ordine di avvio.",
        ),
      ).toBeVisible();
      Object.assign(detail, {
        state: "running",
        preparedRepositories: 1,
        repositories: [
          { id: randomUUID(), repositoryName: "First", pushState: "pending" },
          { id: randomUUID(), repositoryName: "Next", pushState: "pending" },
        ],
      });
      await expect(page.getByText("Repository clonati 1 di 2")).toBeVisible({
        timeout: 10000,
      });
    } finally {
      await page.unroute(matchesQueue);
    }
  } finally {
    await db.query("DELETE FROM forgia_project WHERE client_id=$1", [
      client.id,
    ]);
    await db.query("DELETE FROM forgia_client WHERE id=$1", [client.id]);
  }
}
