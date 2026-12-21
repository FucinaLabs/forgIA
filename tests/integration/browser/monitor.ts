import assert from "node:assert/strict";
import { expect, type Page } from "@playwright/test";

export async function verifyMonitorMetricsBrowser(page: Page, base: string) {
  const api = page.context().request;

  // Verify default monitor settings persisted in DB (audit ON / 365, diagnostics & metrics OFF / 30).
  const initialRes = await api.get(`${base}/api/admin/monitor-settings`);
  assert.equal(initialRes.status(), 200, await initialRes.text());
  const initial = await initialRes.json();
  assert.equal(initial.auditEnabled, true);
  assert.equal(initial.auditRetentionDays, 365);
  assert.equal(initial.diagnosticsEnabled, false);
  assert.equal(initial.diagnosticsRetentionDays, 30);
  assert.equal(initial.metricsEnabled, false);
  assert.equal(initial.metricsRetentionDays, 30);

  // Reject invalid retention days via PATCH API.
  const invalidRes = await api.patch(`${base}/api/admin/monitor-settings`, {
    headers: { origin: base },
    data: { auditRetentionDays: 0 },
  });
  assert.equal(invalidRes.status(), 400);

  // Update custom retention days (e.g. 142) and verify persistence.
  const patchRes = await api.patch(`${base}/api/admin/monitor-settings`, {
    headers: { origin: base },
    data: {
      auditRetentionDays: 142,
      metricsEnabled: false,
      diagnosticsEnabled: false,
    },
  });
  assert.equal(patchRes.status(), 200, await patchRes.text());
  const patched = await patchRes.json();
  assert.equal(patched.auditRetentionDays, 142);

  // Verify Monitor UI shows Configura button when active, and centered disabled box for Metriche.
  await page.goto(`${base}/monitor`);
  await expect(page.getByRole("heading", { name: "Monitor" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Configura" })).toBeVisible();

  const metricsTab = page.getByRole("tab", { name: "Metriche", exact: true });
  await metricsTab.click();
  await expect(page).toHaveURL(/section=metrics/);
  await expect(page.getByText("Turni totali", { exact: true })).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Attiva Metriche" }),
  ).toBeVisible();

  // Enable metrics via the centered disabled box button.
  await page.getByRole("button", { name: "Attiva Metriche" }).click();
  await expect
    .poll(async () => {
      const s = await (
        await api.get(`${base}/api/admin/monitor-settings`)
      ).json();
      return s.metricsRetentionDays;
    })
    .toBe(30);
  await expect(page.getByText("Turni totali", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Configura" })).toBeVisible();

  // Verify saving numeric retention (142) and unlimited (-1 -> null) via Configura modal.
  await page.getByRole("button", { name: "Configura" }).click();
  const modal = page.getByRole("dialog");
  await expect(modal).toBeVisible();
  const retentionInput = modal.getByLabel("Giorni di conservazione");
  await retentionInput.fill("142");
  await modal.getByRole("button", { name: "Salva" }).click();
  await expect(modal).toBeHidden();
  await expect
    .poll(async () => {
      const s = await (
        await api.get(`${base}/api/admin/monitor-settings`)
      ).json();
      return s.metricsRetentionDays;
    })
    .toBe(142);

  await page.getByRole("button", { name: "Configura" }).click();
  await expect(modal).toBeVisible();
  await modal.getByLabel("Giorni di conservazione").fill("-1");
  await modal.getByRole("button", { name: "Salva" }).click();
  await expect(modal).toBeHidden();
  await expect
    .poll(async () => {
      const s = await (
        await api.get(`${base}/api/admin/monitor-settings`)
      ).json();
      return s.metricsRetentionDays;
    })
    .toBe(null);

  // Verify persistence after toggling on.
  const afterEnable = await (
    await api.get(`${base}/api/admin/monitor-settings`)
  ).json();
  assert.equal(afterEnable.metricsEnabled, true);

  for (const window of ["1h", "24h", "7d", "30d"] as const) {
    const res = await api.get(
      `${base}/api/admin/metrics?window=${window}&scope=company`,
    );
    assert.equal(res.status(), 200, await res.text());
    const payload = await res.json();
    assert.equal(payload.window, window);
    assert.equal(payload.scope, "company");
    assert.ok(Array.isArray(payload.series) && payload.series.length > 0);
    assert.ok(Array.isArray(payload.providers));
    assert.ok(Array.isArray(payload.errors));
  }

  const instRes = await api.get(
    `${base}/api/admin/metrics?window=24h&scope=installation`,
  );
  assert.equal(instRes.status(), 200, await instRes.text());
  const instPayload = await instRes.json();
  assert.equal(instPayload.scope, "installation");
  assert.equal(typeof instPayload.runtime?.available, "boolean");

  await expect(
    page.getByText("Rifiuti busy / Timeout", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Latenza media / P95", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Token consumati", { exact: true }),
  ).toBeVisible();

  await expect(
    page.getByRole("img", { name: "Andamento turni ed errori", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("img", { name: "Latenza turni (media e P95)", exact: true }),
  ).toBeVisible();

  await expect(
    page.getByRole("heading", {
      name: "Stato live del pool runtime",
      exact: true,
    }),
  ).toBeVisible();

  await expect(
    page.getByRole("table", {
      name: "Consumi per provider e modello",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("table", {
      name: "Errori e rifiuti recenti",
      exact: true,
    }),
  ).toBeVisible();

  if (instPayload.runtime?.available) {
    await expect(
      page.getByRole("table", {
        name: "Worker AI attivi nel pool",
        exact: true,
      }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Variabili ENV" }).click();
    const configTable = page.getByRole("table", {
      name: "Configurazione runtime attiva",
      exact: true,
    });
    await expect(configTable).toBeVisible();
    await expect(configTable.getByText("FORGIA_AI_WORKERS")).toBeVisible();
    await expect(configTable.getByText("FORGIA_AI_QUEUE_LIMIT")).toBeVisible();
  }

  // Restore defaults cleanly.
  const restoreRes = await api.patch(`${base}/api/admin/monitor-settings`, {
    headers: { origin: base },
    data: {
      auditEnabled: true,
      auditRetentionDays: 365,
      diagnosticsEnabled: false,
      diagnosticsRetentionDays: 30,
      metricsEnabled: false,
      metricsRetentionDays: 30,
    },
  });
  assert.equal(restoreRes.status(), 200, await restoreRes.text());
}

export async function verifyDiagnosticSharing(
  page: Page,
  base: string,
  reference: string,
  parent: string,
) {
  const dialog = page.getByRole("dialog");
  const context = page.context();
  await page.bringToFront();
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: base,
  });
  try {
    await dialog.getByRole("button", { name: "Copia JSON" }).click();
    await dialog.getByText("Dettagli copiati", { exact: true }).waitFor();
    const copied = JSON.parse(
      await page.evaluate(() => navigator.clipboard.readText()),
    );
    assert.equal(copied.referenceId, reference);
    assert.equal(copied.details.operation.name, "projects.create");
    assert.equal(copied.details.parentCorrelationId, parent);
    assert.equal(copied.details.input.fields.description, undefined);
    await dialog.getByRole("button", { name: "Copia report issue" }).click();
    await dialog.getByText("Report copiato", { exact: true }).waitFor();
    const markdown = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok(
      markdown.includes(reference) && markdown.includes("POST /api/projects"),
    );
    assert.ok(
      markdown.includes(
        "createProject .output/server/chunks/routes/api/projects.mjs:88:12",
      ),
    );
    assert.ok(markdown.includes(JSON.stringify(copied.details, null, 2)));
  } finally {
    await page.evaluate(() => navigator.clipboard.writeText(""));
    await context.clearPermissions();
  }
  await dialog
    .locator("dd")
    .filter({ hasText: parent })
    .getByRole("button", { name: "Filtra correlati" })
    .click();
  await dialog.waitFor({ state: "hidden" });
  await page.waitForURL((url) => url.searchParams.get("q") === parent);
  const related = page
    .getByRole("table", { name: "Log tecnici", exact: true })
    .getByRole("row")
    .filter({ hasText: parent });
  await related.getByText("Evento meno recente", { exact: true }).waitFor();
  await page.reload();
  await related.getByText("Evento meno recente", { exact: true }).waitFor();
  assert.equal(
    await page
      .getByLabel("Cerca nei log tecnici", { exact: true })
      .inputValue(),
    parent,
  );
}
