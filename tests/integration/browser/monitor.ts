import assert from "node:assert/strict";
import { expect, type Page } from "@playwright/test";

export async function verifyMonitorMetricsBrowser(page: Page, base: string) {
  const api = page.context().request;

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

  await page.goto(`${base}/monitor`);
  await expect(page.getByRole("heading", { name: "Monitor" })).toBeVisible();

  const metricsTab = page.getByRole("tab", { name: "Metriche", exact: true });
  await metricsTab.click();
  await expect(page).toHaveURL(/section=metrics/);

  await expect(page.getByText("Turni totali", { exact: true })).toBeVisible();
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
    const configTable = page.getByRole("table", {
      name: "Configurazione runtime attiva",
      exact: true,
    });
    await expect(configTable).toBeVisible();
    await expect(configTable.getByText("FORGIA_AI_WORKERS")).toBeVisible();
    await expect(configTable.getByText("FORGIA_AI_QUEUE_LIMIT")).toBeVisible();
  }
}
