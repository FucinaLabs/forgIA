import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { writeFile, rm } from "node:fs/promises";
import pg from "pg";
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import {
  button,
  choose,
  post,
  read,
  headers,
  expectStatus,
  submit,
} from "./resource-actions";
import { encryptValue } from "../../../server/lib/encryption";
import type { AdminMetricsResponse } from "../../../shared/types/metrics";

const settings = "/api/admin/monitor-settings",
  metrics = "/api/admin/metrics",
  audit = "/api/admin/audit";
const snapshot = {
  collectedAt: "2026-03-01T10:00:00Z",
  startedAt: "2026-03-01T09:00:00Z",
  uptimeSeconds: 3600,
  config: {
    concurrency: 3,
    queueLimit: 5,
    queueTimeoutMs: 1000,
    timeoutMs: 4000,
    fixtureMode: true,
  },
  live: { activeTurns: 1, queuedTurns: 2, readingTurns: 0, maxQueueDepth: 3 },
  counters: {
    turnsTotal: 10,
    turnsSucceeded: 7,
    turnsFailed: 1,
    turnsTimeout: 1,
    turnsBusy: 1,
    turnsAborted: 0,
    queueRejectedFull: 1,
    queueTimedOut: 0,
  },
  memory: { rssBytes: 1000, heapUsedBytes: 200, heapTotalBytes: 500 },
  workers: [
    {
      address: "worker-alpha",
      status: "ok",
      busy: true,
      stage: "reading",
      turnsCompleted: 5,
      turnsFailed: 1,
      maxToolCalls: 18,
    },
    { address: "worker-beta", status: "ok", busy: false, turnsCompleted: 2 },
    { address: "worker-gamma", status: "unreachable", busy: false },
  ],
};
export async function verifyMonitor(
  t: TestContext,
  page: Page,
  member: APIRequestContext,
  email: string,
  actor: string,
) {
  const connectionString = process.env.FORGIA_TEST_DATABASE_URL!;
  assert.equal(new URL(connectionString).hostname, "127.0.0.1");
  assert.equal(new URL(connectionString).pathname, "/forgia_test");
  Object.assign(process.env, {
    DATABASE_URL: connectionString,
    FORGIA_URL: process.env.FORGIA_TEST_URL,
    BETTER_AUTH_SECRET: "integration-only-auth-secret-32-characters-minimum",
    FORGIA_BOOTSTRAP_TOKEN: "integration-only-bootstrap-token-32-characters",
  });
  const db = new pg.Pool({ connectionString });
  const file = ".data/git-test/live-metrics.json";
  t.after(async () => {
    await db.end();
    await rm(file, { force: true });
  });
  const api = page.request;
  const org = (await read(api, "/api/identity")).organizationId;
  const other = (
    await post(
      api,
      "/api/organizations",
      { name: "Separate metrics", description: "" },
      201,
    )
  ).id;
  const patch = async (data: Record<string, unknown>) =>
    expectStatus(await api.patch(settings, { headers, data }), 200);
  const table = (name: string) =>
    page.getByRole("table", { name, exact: true });
  const configure = async (days: number) => {
    await button(page, "Configura").click();
    const modal = page.getByRole("dialog");
    await modal.getByLabel("Giorni di conservazione").fill(String(days));
    await submit(page, button(modal, "Salva"), "PATCH", settings);
    await expect(modal).toBeHidden();
  };
  await t.test(
    "Audit filters, paging, scope, refresh and permission changes",
    async () => {
      for (const route of [metrics, audit, settings, "/api/admin/diagnostics"])
        await expectStatus(await member.get(route), 403);
      await post(api, "/api/organizations/" + org + "/members", {
        email,
        isAdmin: true,
        expectedIsAdmin: false,
      });
      for (const route of [metrics, audit])
        await expectStatus(
          await member.get(route + "?scope=installation"),
          403,
        );
      await expectStatus(
        await member.patch(settings, {
          headers,
          data: { metricsEnabled: true },
        }),
        403,
      );
      await db.query(
        "INSERT INTO organization_default.forgia_audit(actor_id,action,target_id,created_at) SELECT $1,'client.created','audit-fixture-'||n,now() FROM generate_series(1,23) n ORDER BY n",
        [actor],
      );
      await db.query(
        "INSERT INTO public.forgia_installation_audit(actor_id,action,target_id) VALUES($1,'user.created','audit-fixture-root')",
        [actor],
      );
      const filtered =
        audit +
        "?target=fixture-23&actor=OWNER&action=client.created&from=2020-01-01&to=2099-12-31";
      assert.equal((await read(member, filtered)).total, 1);
      for (const [param, val] of [
        ["from", "2099-01-01"],
        ["to", "2020-01-01"],
        ["action", "client.updated"],
        ["actor", "other"],
        ["target", "none"],
      ]) {
        const url = new URL(filtered, process.env.FORGIA_TEST_URL);
        url.searchParams.set(param!, val!);
        assert.equal((await read(api, url.href)).total, 0);
      }
      assert.equal(
        (
          await expectStatus(
            await api.get(filtered, {
              headers: { "x-forgia-organization": other },
            }),
            200,
          )
        ).total,
        0,
      );
      await page.goto("/monitor?pageSize=10");
      const search = page.getByLabel("Cerca nel registro");
      await search.fill("audit-fixture");
      await search.press("Enter");
      // The unfiltered first page has the same 10 rows. Observe the router
      // commit independently from the table before paging or reloading.
      const auditPage = (number: number) => (url: URL) =>
        url.pathname === "/monitor" &&
        url.searchParams.get("q") === "audit-fixture" &&
        url.searchParams.get("pageSize") === "10" &&
        Number(url.searchParams.get("page") ?? "1") === number;
      await expect(page).toHaveURL(auditPage(1));
      const log = table("Log");
      await expect(log).toContainText("audit-fixture-23");
      await expect(log.locator("tbody tr")).toHaveCount(10);
      await page.getByLabel(/^(Pagina seguente|Next page)$/).click();
      await expect(log).toContainText("audit-fixture-13");
      await expect(page).toHaveURL(auditPage(2));
      await page.reload();
      await expect(page).toHaveURL(auditPage(2));
      await expect(search).toHaveValue("audit-fixture");
      await expect(log).toContainText("audit-fixture-13");
      await choose(page, "Ambito del registro", "Installazione");
      await expect(log).toContainText("audit-fixture-root");
      await expect(log).not.toContainText("audit-fixture-13");
      await db.query(
        "INSERT INTO public.forgia_installation_audit(action,target_id) VALUES('user.created','audit-fixture-latest')",
      );
      await submit(page, button(page, "Aggiorna log"), "GET", audit);
      await expect(log.locator("tbody tr").first()).toContainText(
        "audit-fixture-latest",
      );
      await configure(2);
      assert.equal((await read(api, settings)).auditRetentionDays, 2);
    },
  );
  await t.test(
    "Independent concurrent retention patches preserve both changes",
    async () => {
      const lock = await db.connect();
      try {
        await lock.query("BEGIN");
        await lock.query(
          "SELECT id FROM public.forgia_monitor_settings FOR UPDATE",
        );
        const both = Promise.all([
          patch({ metricsRetentionDays: 90 }),
          patch({ diagnosticsRetentionDays: 70 }),
        ]);
        try {
          await expect
            .poll(async () =>
              Number(
                (
                  await db.query(
                    "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%forgia_monitor_settings%'",
                  )
                ).rows[0].count,
              ),
            )
            .toBe(2);
        } finally {
          await lock.query("COMMIT");
          await both;
        }
        const saved = await read(api, settings);
        assert.deepEqual(
          [saved.metricsRetentionDays, saved.diagnosticsRetentionDays],
          [90, 70],
        );
      } finally {
        lock.release();
      }
    },
  );
  await t.test(
    "Re-enabling metrics must preserve unlimited retention",
    async () => {
      await patch({ metricsEnabled: false, metricsRetentionDays: null });
      await page.goto("/monitor?section=metrics");
      await submit(page, button(page, "Attiva Metriche"), "PATCH", settings);
      const saved = await read(api, settings);
      assert.equal(saved.metricsEnabled, true);
      assert.equal(saved.metricsRetentionDays, null);
    },
  );
  await t.test(
    "Invalid durations cannot silently change the policy",
    async () => {
      await page.goto("/monitor");
      await button(page, "Configura").click();
      const modal = page.getByRole("dialog");
      try {
        for (const value of ["0", "-2", "1.5", "3651", ""]) {
          await modal.getByLabel("Giorni di conservazione").fill(value);
          await expect(button(modal, "Salva")).toBeDisabled();
        }
        await expect(
          modal.getByText(
            "La registrazione degli eventi di audit rimane attiva.",
          ),
        ).toBeVisible();
      } finally {
        await button(modal, "Annulla").click();
      }
    },
  );
  await patch({
    metricsEnabled: true,
    diagnosticsEnabled: true,
    metricsRetentionDays: null,
    auditRetentionDays: 2,
    diagnosticsRetentionDays: 2,
  });
  await db.query(
    `INSERT INTO public.forgia_runtime_turn_metric(organization_id,provider,model,outcome,duration_ms,input_tokens,output_tokens,created_at)
 SELECT $1,'lab','fixture','succeeded',100,11,7,now()-age FROM unnest(ARRAY[interval '1 minute',interval '59 minutes',interval '23 hours 59 minutes',interval '6 days 23 hours 59 minutes',interval '29 days 23 hours 59 minutes',interval '31 days']) age`,
    [org],
  );
  await db.query(
    `INSERT INTO public.forgia_runtime_turn_metric(organization_id,provider,model,outcome,duration_ms,error_code) VALUES
 ($1,'lab','fixture','busy',200,'runtime-busy'),($1,'lab','fixture','timeout',300,'runtime-timeout'),($1,'lab','fixture','failed',400,'provider-failed'),($2,'foreign','hidden','succeeded',600,null)`,
    [org, other],
  );
  await writeFile(file, JSON.stringify(snapshot));
  const windows = [
    ["1h", "Ultima ora", 5, 300000],
    ["24h", "Ultime 24 ore", 6, 3600000],
    ["7d", "Ultimi 7 giorni", 7, 86400000],
    ["30d", "Ultimi 30 giorni", 8, 86400000],
  ] as const;
  await page.goto("/monitor?section=metrics");
  for (const [window, label, n, step] of windows) {
    await t.test(
      "Recorded metrics agree with summary, series and charts " + window,
      async () => {
        const data: AdminMetricsResponse = await read(
          member,
          metrics + "?window=" + window,
        );
        assert.equal(data.runtime.snapshot, undefined);
        const successes = n - 3;
        assert.deepEqual(data.summary, {
          turnsTotal: n,
          turnsSucceeded: successes,
          turnsBusy: 1,
          turnsTimeout: 1,
          turnsFailed: 1,
          inputTokens: successes * 11,
          outputTokens: successes * 7,
          avgDurationMs: Math.round((successes * 100 + 900) / n),
          p95DurationMs: 400 - 5 * (n - 1),
          successRatePercent: Math.round((successes * 1000) / n) / 10,
        });
        assert.equal(data.providers.length, 1);
        assert.equal(data.providers[0]?.provider, "lab");
        assert.deepEqual(
          data.errors.map((e) => [e.code, e.count]),
          [
            ["provider-failed", 1],
            ["runtime-busy", 1],
            ["runtime-timeout", 1],
          ],
        );
        assert.equal(
          data.series.reduce((s, b) => s + b.total, 0),
          n,
        );
        assert.equal(
          data.series.reduce((s, b) => s + b.tokens, 0),
          successes * 18,
        );
        for (const [i, b] of data.series.entries())
          if (i)
            assert.equal(
              Date.parse(b.bucket) - Date.parse(data.series[i - 1]!.bucket),
              step,
            );
        // A second query across a bucket boundary can legitimately have different bars.
        const [response] = await Promise.all([
          page.waitForResponse((r) => {
            const url = new URL(r.url());
            return (
              url.pathname === metrics &&
              url.searchParams.get("window") === window &&
              r.ok()
            );
          }),
          choose(page, "Finestra temporale metriche", label),
        ]);
        const displayed: AdminMetricsResponse = await response.json();
        assert.deepEqual(displayed.summary, data.summary);
        assert.equal(
          displayed.series.reduce((s, b) => s + b.total, 0),
          n,
        );
        await expect(
          page.getByText("In: " + successes * 11 + " · Out: " + successes * 7, {
            exact: true,
          }),
        ).toBeVisible();
        await expect(table("Consumi per provider e modello")).toContainText(
          successes * 11 + " / " + successes * 7,
        );
        await expect(table("Errori e rifiuti recenti")).toContainText(
          "provider-failed",
        );
        for (const [title, values] of [
          [
            "Andamento turni ed errori",
            displayed.series.map(
              (b) =>
                "Riusciti: " +
                b.succeeded +
                ", Busy: " +
                b.busy +
                ", Errori/Timeout: " +
                (b.failed + b.timeout),
            ),
          ],
          [
            "Latenza turni (media e P95)",
            displayed.series.map(
              (b) =>
                "Media: " +
                b.avgDurationMs +
                " ms, P95: " +
                b.p95DurationMs +
                " ms",
            ),
          ],
        ] as const) {
          const bars = page.getByRole("img", { name: title }).locator("title");
          await expect(bars).toHaveCount(values.length);
          assert.deepEqual(
            (await bars.allTextContents()).map((s) => s.split(" · ").at(-1)),
            values,
          );
        }
      },
    );
  }
  await t.test(
    "Live worker status, installation aggregate and offline coordinator",
    async () => {
      const data = await read(api, metrics + "?window=30d&scope=installation");
      assert.equal(data.summary.turnsTotal, 9);
      assert.deepEqual(data.runtime.snapshot, snapshot);
      await page.goto("/monitor?section=metrics&window=30d");
      await choose(page, "Ambito metriche", "Installazione");
      await expect(table("Consumi per provider e modello")).toContainText(
        "hidden",
      );
      const workers = table("Worker AI attivi nel pool");
      for (const [address, state] of [
        ["alpha", "Occupato (reading)"],
        ["beta", "Idle"],
        ["gamma", "Non raggiungibile"],
      ] as const)
        await expect(
          workers.getByRole("row").filter({ hasText: "worker-" + address }),
        ).toContainText(state);
      await configure(2);
      await page.reload();
      await expect(workers).toContainText("worker-beta");
      await rm(file);
      await submit(page, button(page, "Aggiorna"), "GET", metrics);
      await expect(page.getByText("http-503", { exact: false })).toBeVisible();
      await expect(workers).toBeHidden();
      await expect(table("Consumi per provider e modello")).toContainText(
        "hidden",
      );
    },
  );
  await t.test(
    "Periodic retention honors all three persisted policies",
    async () => {
      await page.goto("/monitor?section=technical");
      await configure(2);
      await page.reload();
      const saved = await read(api, settings);
      assert.deepEqual(
        [
          saved.auditRetentionDays,
          saved.diagnosticsRetentionDays,
          saved.metricsRetentionDays,
        ],
        [2, 2, 2],
      );
      const counts = async () =>
        (
          await db.query(`SELECT
   (SELECT count(*)::int FROM organization_default.forgia_audit WHERE action='lab.retention') AS org,
   (SELECT count(*)::int FROM public.forgia_installation_audit WHERE action='lab.retention') AS installation,
   (SELECT count(*)::int FROM public.forgia_diagnostic WHERE event='lab-retention') AS logs,
   (SELECT count(*)::int FROM public.forgia_runtime_turn_metric WHERE provider='retention') AS metrics`)
        ).rows[0];
      for (const table of [
        "organization_default.forgia_audit",
        "public.forgia_installation_audit",
      ])
        await db.query(
          "INSERT INTO " +
            table +
            "(action,created_at) SELECT 'lab.retention',now()-age FROM unnest(ARRAY[interval '1 day',interval '3 days']) age",
        );
      await db.query(
        "INSERT INTO public.forgia_diagnostic(source,event,created_at,details_encrypted) SELECT 'server','lab-retention',now()-age,$1 FROM unnest(ARRAY[interval '1 day',interval '3 days']) age",
        [encryptValue("{}", "diagnostic", "installation")],
      );
      await db.query(
        "INSERT INTO public.forgia_runtime_turn_metric(provider,outcome,duration_ms,created_at) SELECT 'retention','failed',1,now()-age FROM unnest(ARRAY[interval '1 day',interval '3 days']) age",
      );
      assert.deepEqual(await counts(), {
        org: 2,
        installation: 2,
        logs: 2,
        metrics: 2,
      });
      await db.query(
        "UPDATE public.forgia_housekeeping SET due_at=now(),revision=revision+1",
      );
      await db.query(
        "UPDATE public.forgia_periodic SET next_run=now() WHERE task IN ('cleanup','housekeeping')",
      );
      await expect
        .poll(counts, { timeout: 40000, intervals: [500, 1000, 2000] })
        .toEqual({ org: 1, installation: 1, logs: 1, metrics: 1 });
      for (const table of [
        "organization_default.forgia_audit",
        "public.forgia_installation_audit",
        "public.forgia_diagnostic",
        "public.forgia_runtime_turn_metric",
      ]) {
        const where = table.includes("audit")
          ? "action='lab.retention'"
          : table.includes("diagnostic")
            ? "event='lab-retention'"
            : "provider='retention'";
        assert.equal(
          (
            await db.query(
              "SELECT created_at > now()-interval '2 days' AS kept FROM " +
                table +
                " WHERE " +
                where,
            )
          ).rows[0].kept,
          true,
        );
      }
    },
  );
}
