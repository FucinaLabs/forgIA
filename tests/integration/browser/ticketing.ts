import type { BrowserDiagnostics } from "../../support/browser-diagnostics";
import assert from "node:assert/strict";
import { expect, type Page } from "@playwright/test";
import { setColorMode } from "../../support/color-mode";
export async function verifyTicketingBrowser(
  page: Page,
  base: string,
  id: string,
  diagnostics: BrowserDiagnostics,
) {
  async function switchSystem(name: RegExp) {
    await page
      .locator('[aria-label="Sistemi di ticketing"]')
      .getByRole("tab", { name })
      .click();
  }
  await page.goto(`${base}/integrazioni`);
  const systemsTable = page.getByRole("table", {
    name: "Integrazioni",
    exact: true,
  });
  const search = page.getByRole("searchbox", {
    name: "Cerca integrazioni",
    exact: true,
  });
  await systemsTable.waitFor();
  const tableBox = await systemsTable.boundingBox();
  const searchBox = await search.boundingBox();
  const viewBox = await page
    .getByRole("button", { name: "Mostra a schede", exact: true })
    .boundingBox();
  const requiredGap = await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.height = "var(--ds-section-gap)";
    document.body.append(probe);
    const value = probe.getBoundingClientRect().height;
    probe.remove();
    return value;
  });
  assert.ok(
    tableBox &&
      searchBox &&
      tableBox.y - searchBox.y - searchBox.height >= requiredGap,
    "Search and table share the clients spacing",
  );
  assert.ok(
    tableBox &&
      searchBox &&
      viewBox &&
      searchBox.x + searchBox.width <= viewBox.x &&
      searchBox.x >= tableBox.x - 2 &&
      viewBox.x + viewBox.width <= tableBox.x + tableBox.width + 2,
    "Search and view switcher remain within the integrations table width",
  );
  await page
    .getByRole("button", { name: "Aggiungi integrazione", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: /GitLab/ })).toBeEnabled();
  const redmine = page.getByRole("menuitem", { name: "Redmine", exact: true });
  await expect(redmine.locator("img")).toHaveAttribute(
    "src",
    "/brand/providers/redmine.ico",
  );
  await redmine.click();
  let dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Collega Redmine", exact: true }),
  ).toBeVisible();
  await dialog.getByLabel("Nome", { exact: true }).fill("Redmine browser");
  await dialog
    .getByLabel("URL Redmine", { exact: true })
    .fill("https://git-fixture:9443/redmine");
  await dialog.getByRole("button", { name: "Collega", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await page
    .getByRole("row")
    .filter({ hasText: "Redmine browser" })
    .getByRole("button", { name: "Collega chiave personale", exact: true })
    .click();
  dialog = page.getByRole("dialog");
  const key = dialog.getByLabel("Chiave API", { exact: true });
  await key.fill("fixture-redmine-admin");
  await expect(key).toHaveAttribute("type", "password");
  await dialog
    .getByRole("button", { name: "Verifica e salva", exact: true })
    .click();
  await dialog.waitFor({ state: "hidden" });
  await expect(
    systemsTable.getByRole("columnheader", {
      name: "Integrazione",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    systemsTable.getByRole("columnheader", {
      name: "Configurazione",
      exact: true,
    }),
  ).toBeVisible();
  for (const hiddenHeader of [
    "Servizio",
    "URL",
    "Progetti associati",
    "Modello",
    "Predefinito",
  ]) {
    await expect(
      systemsTable.getByRole("columnheader", {
        name: hiddenHeader,
        exact: true,
      }),
    ).toHaveCount(0);
  }
  const redmineRow = systemsTable
    .getByRole("row")
    .filter({ hasText: "Redmine browser" });
  const redmineFirstCell = redmineRow.getByRole("cell").first();
  await expect(redmineFirstCell).toContainText("Redmine browser");
  await expect(redmineFirstCell).toContainText("Redmine");
  await expect(redmineFirstCell.locator("img")).toHaveAttribute(
    "src",
    "/brand/providers/redmine.ico",
  );
  await expect(redmineRow).toContainText("git-fixture:9443/redmine");
  await expect(redmineRow).toContainText("0 progetti associati");
  await expect(
    redmineRow.getByRole("button", { name: /Progetti · Redmine browser/ }),
  ).toHaveCount(0);
  for (const mode of ["light", "dark"] as const) {
    await setColorMode(page, mode);
    await expect(
      page.getByRole("table", {
        name: "Integrazioni",
        exact: true,
      }),
    ).toBeVisible();
    await page.screenshot({
      path: `.data/test-artifacts/ticketing-systems-${mode}.png`,
      fullPage: true,
    });
  }
  await page.setViewportSize({ width: 375, height: 812 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`${base}/progetti/${id}#ticket`);
  await page
    .getByRole("button", { name: "Associa progetto al ticketing", exact: true })
    .click();
  await expect(
    page.getByRole("button", {
      name: "Integrazioni dell’organizzazione",
      exact: true,
    }),
  ).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Redmine", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Sistema di ticketing", { exact: true }).click();
  await page
    .getByRole("option", { name: "Redmine browser", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "Progetto Redmine", exact: true })
    .click();
  await page
    .getByPlaceholder("Cerca progetto Redmine", { exact: true })
    .fill("Fix");
  await page.getByRole("option", { name: "Fixture", exact: true }).click();
  await dialog
    .getByRole("button", { name: "Progetto Redmine", exact: true })
    .click();
  await page
    .getByPlaceholder("Cerca progetto Redmine", { exact: true })
    .fill("Other");
  await expect(
    page.getByRole("option", { name: "Other 0", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    dialog.getByRole("button", { name: "Progetto Redmine", exact: true }),
  ).toContainText("Fixture");
  await dialog.getByRole("button", { name: "Collega", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await expect(
    page.getByRole("button", { name: "Collega chiave personale", exact: true }),
  ).toHaveCount(0);
  const linkage = page.getByRole("region", {
    name: "Ticket di Redmine browser",
    exact: true,
  });
  const table = linkage.getByRole("table", { name: "Ticket assegnati a me" });
  await expect(
    page.getByRole("heading", { name: "Ticket", level: 1, exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Redmine browser · Fixture", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Azioni ticketing", exact: true })
    .click();
  await expect(
    page.getByRole("menuitem", { name: "Aggiorna ticket" }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Apri progetto esterno" }),
  ).toHaveAttribute("target", "_blank");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Modifica dati", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Sistema di ticketing", exact: true }),
  ).toHaveCount(0);
  await expect(
    table.getByText("Fixture ticket 1", { exact: true }),
  ).toBeVisible();
  await expect(
    table
      .getByRole("row")
      .filter({ hasText: "Fixture ticket 1" })
      .first()
      .getByRole("link", { name: "Apri in Redmine", exact: true }),
  ).toHaveAttribute("target", "_blank");
  await expect(
    page.getByRole("button", { name: "Stati dei ticket", exact: true }),
  ).toHaveCount(0);
  await linkage.getByLabel("Stato del ticket", { exact: true }).click();
  await expect(
    page.getByRole("option", { name: "Tutti gli stati", exact: true }),
  ).toBeVisible();
  await page.getByRole("option", { name: "In progress", exact: true }).click();
  await expect(
    table.getByText("Fixture ticket 21", { exact: true }),
  ).toBeVisible();
  await expect(
    table.getByText("Fixture ticket 1", { exact: true }),
  ).toHaveCount(0);
  await linkage.getByLabel("Stato del ticket", { exact: true }).click();
  await page
    .getByRole("option", { name: "Tutti gli stati", exact: true })
    .click();
  await expect(
    table.getByText("Fixture ticket 1", { exact: true }),
  ).toBeVisible();
  await linkage.getByLabel("Stato del ticket", { exact: true }).click();
  await page.getByRole("option", { name: "In progress", exact: true }).click();
  await expect(
    table.getByText("Fixture ticket 1", { exact: true }),
  ).toHaveCount(0);
  await linkage
    .getByPlaceholder("Cerca nei titoli dei ticket")
    .fill("ticket 23");
  await expect(
    table.getByText("Fixture ticket 23", { exact: true }),
  ).toBeVisible();
  await expect(
    table.getByText("Fixture ticket 1", { exact: true }),
  ).toHaveCount(0);
  const request = page.context().request;
  const headers = { Origin: base };
  const added = await request.post(base + "/api/ticketing/systems", {
    headers,
    data: {
      provider: "redmine",
      name: "Redmine secondario",
      url: "https://git-fixture:9443/redmine/second",
    },
  });
  assert.equal(added.status(), 200, await added.text());
  const secondSystem = (await added.json()).id;
  assert.equal(
    (
      await request.post(base + `/api/ticketing/systems/${secondSystem}`, {
        headers,
        data: { action: "credential", key: "fixture-redmine-admin" },
      })
    ).status(),
    200,
  );
  const associated = await request.post(
    base + `/api/projects/${id}/ticketing`,
    { headers, data: { systemId: secondSystem, externalProject: "fixture" } },
  );
  assert.equal(associated.status(), 200, await associated.text());
  await page.goto(`${base}/integrazioni`);
  await page
    .getByRole("row")
    .filter({ hasText: "Redmine secondario" })
    .getByRole("button", { name: /Progetti · Redmine secondario/ })
    .click();
  const projectsDialog = page.getByRole("dialog", {
    name: "Progetti",
    exact: true,
  });
  await expect(
    projectsDialog.locator(`a[href^="/progetti/${id}"]`),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.goto(`${base}/progetti/${id}#ticket`);
  await page.reload();
  const secondary = page.getByRole("region", {
    name: "Ticket di Redmine secondario",
    exact: true,
  });
  const secondTable = secondary.getByRole("table", {
    name: "Ticket assegnati a me",
    exact: true,
  });
  await switchSystem(/^Redmine secondario/);
  await expect(
    secondTable.getByText("Fixture ticket 1", { exact: true }),
  ).toBeVisible();
  await switchSystem(/^Redmine browser/);
  await expect(
    table.getByText("Fixture ticket 1", { exact: true }),
  ).toBeVisible();
  await linkage
    .getByRole("button", { name: "Pagina seguente", exact: true })
    .click();
  await expect(
    table.getByText("Fixture ticket 21", { exact: true }),
  ).toBeVisible();
  await switchSystem(/^Redmine secondario/);
  await expect(
    secondTable.getByText("Fixture ticket 1", { exact: true }),
  ).toBeVisible();
  await expect(
    secondTable.getByText("Fixture ticket 21", { exact: true }),
  ).toHaveCount(0);
  await switchSystem(/^Redmine browser/);
  await linkage
    .getByPlaceholder("Cerca nei titoli dei ticket")
    .fill("ticket 23");
  await expect(
    table.getByText("Fixture ticket 23", { exact: true }),
  ).toBeVisible();
  await expect(
    table.getByText("Fixture ticket 21", { exact: true }),
  ).toHaveCount(0);
  await switchSystem(/^Redmine secondario/);
  await secondary.getByLabel("Stato del ticket", { exact: true }).click();
  await page.getByRole("option", { name: "In progress", exact: true }).click();
  await expect(
    secondTable.getByText("Fixture ticket 21", { exact: true }),
  ).toBeVisible();
  await expect(
    table.getByText("Fixture ticket 21", { exact: true }),
  ).toHaveCount(0);
  for (const mode of ["light", "dark"] as const) {
    await setColorMode(page, mode);
    await page.screenshot({
      path: `.data/test-artifacts/ticketing-project-${mode}.png`,
      fullPage: true,
      animations: "disabled",
    });
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await switchSystem(/^Redmine secondario/);
  await expect(
    page
      .locator('[aria-label="Sistemi di ticketing"]')
      .getByRole("tab", { name: /^Redmine secondario/ }),
  ).toHaveAttribute("aria-selected", "true");
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );
  await page.keyboard.press("Tab");
  assert.ok(
    await page.evaluate(() => document.activeElement !== document.body),
  );
  await page.screenshot({
    path: ".data/test-artifacts/ticketing-project-mobile.png",
    fullPage: true,
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  const list = await (
    await request.get(base + `/api/projects/${id}/ticketing`)
  ).json();
  const firstConnection = list.items.find(
    (item: { systemId: string }) => item.systemId !== secondSystem,
  ).id;
  const path = base + `/api/projects/${id}/ticketing/${firstConnection}`;
  await diagnostics.allowFailure(
    (url, status) => url === path && status === 502,
    async () => {
      await page.route(path, (route) =>
        route.fulfill({
          status: 502,
          json: { message: "Fixture provider unavailable" },
        }),
      );
      await switchSystem(/^Redmine browser/);
      await linkage
        .getByPlaceholder("Cerca nei titoli dei ticket")
        .fill("ticket 22");
      await expect(table.getByText(/Fixture ticket/)).toHaveCount(0);
      await switchSystem(/^Redmine secondario/);
      await expect(
        secondTable.getByText("Fixture ticket 21", { exact: true }),
      ).toBeVisible();
      await page.unroute(path);
    },
  );
  await switchSystem(/^Redmine browser/);
  await page
    .getByRole("button", { name: "Azioni ticketing", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Scollega associazione", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("textbox", { name: "Per confermare, inserisci:" })
    .fill("SCOLLEGA");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Scollega", exact: true })
    .click();
  await expect(linkage).toHaveCount(0);
  await expect(
    secondTable.getByText("Fixture ticket 21", { exact: true }),
  ).toBeVisible();
  const remaining = await (
    await request.get(base + `/api/projects/${id}/ticketing`)
  ).json();
  assert.deepEqual(
    remaining.items.map((item: { systemId: string }) => item.systemId),
    [secondSystem],
  );
  // Add a different provider through the same company/project UI.
  await page.goto(`${base}/integrazioni`);
  await page
    .getByRole("button", { name: "Aggiungi integrazione", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "GitLab", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nome", { exact: true }).fill("GitLab browser");
  await dialog
    .getByLabel("URL GitLab", { exact: true })
    .fill("https://git-fixture:9443/gitlab/no-total");
  await dialog.getByRole("button", { name: "Collega", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await page
    .getByRole("row")
    .filter({ hasText: "GitLab browser" })
    .getByRole("button", { name: "Collega chiave personale", exact: true })
    .click();
  dialog = page.getByRole("dialog");
  await expect(
    dialog.getByText(
      "Usa un personal access token GitLab con ambito read_api.",
      { exact: true },
    ),
  ).toBeVisible();
  await dialog
    .getByLabel("Chiave API", { exact: true })
    .fill("fixture-gitlab-admin");
  await dialog
    .getByRole("button", { name: "Verifica e salva", exact: true })
    .click();
  await dialog.waitFor({ state: "hidden" });
  await page.goto(`${base}/progetti/${id}#ticket`);
  await page
    .getByRole("button", { name: "Associa progetto al ticketing", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "GitLab", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Sistema di ticketing", { exact: true }).click();
  await expect(
    page.getByRole("option", { name: "Redmine browser", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("option", { name: "GitLab browser", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "Progetto GitLab", exact: true })
    .click();
  await page
    .getByPlaceholder("Cerca progetto GitLab", { exact: true })
    .fill("Fixture");
  await page
    .getByRole("option", { name: "Fixture / GitLab", exact: true })
    .click();
  await dialog.getByRole("button", { name: "Collega", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  const gitlab = page.getByRole("region", {
    name: "Ticket di GitLab browser",
    exact: true,
  });
  await expect(
    gitlab.getByText("GitLab issue 1", { exact: true }),
  ).toBeVisible();
  await gitlab
    .getByRole("button", { name: "Pagina successiva", exact: true })
    .click();
  await expect(
    gitlab.getByText("GitLab issue 23", { exact: true }),
  ).toBeVisible();
  await expect(
    gitlab.getByRole("button", { name: "Pagina successiva", exact: true }),
  ).toBeDisabled();
  await expect(
    gitlab
      .getByRole("row")
      .filter({ hasText: "GitLab issue 23" })
      .getByRole("link", { name: "Apri in GitLab", exact: true }),
  ).toHaveAttribute(
    "href",
    "https://git-fixture:9443/gitlab/no-total/fixture/gitlab/-/issues/23",
  );
  await gitlab
    .getByRole("button", { name: "Stato del ticket", exact: true })
    .click();
  await page.getByRole("option", { name: "Closed", exact: true }).click();
  await expect(
    gitlab.getByText("GitLab issue 21", { exact: true }),
  ).toBeVisible();
  for (const mode of ["light", "dark"] as const) {
    await setColorMode(page, mode);
    await page.screenshot({
      path: `.data/test-artifacts/gitlab-ticketing-${mode}.png`,
      fullPage: true,
    });
  }
  await page.setViewportSize({ width: 375, height: 812 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );
  await page.screenshot({
    path: ".data/test-artifacts/gitlab-ticketing-mobile.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`${base}/integrazioni`);
  await page
    .getByRole("button", { name: "Aggiungi integrazione", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "GitHub", exact: true }).click();
  dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Collega GitHub", exact: true }),
  ).toBeVisible();
  await expect(dialog.getByLabel("URL GitHub", { exact: true })).toHaveValue(
    "https://github.com",
  );
  await dialog.getByLabel("Nome", { exact: true }).fill("GitHub browser");
  await dialog
    .getByLabel("URL GitHub", { exact: true })
    .fill("https://git-fixture:9443/github/browser");
  await dialog.getByRole("button", { name: "Collega", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await page
    .getByRole("row")
    .filter({ hasText: "GitHub browser" })
    .getByRole("button", { name: "Collega chiave personale", exact: true })
    .click();
  dialog = page.getByRole("dialog");
  await expect(
    dialog.getByText(
      "Usa un token personale GitHub con accesso ai repository scelti e permesso Issues in lettura.",
      { exact: true },
    ),
  ).toBeVisible();
  await dialog
    .getByLabel("Chiave API", { exact: true })
    .fill("fixture-github-admin");
  await dialog
    .getByRole("button", { name: "Verifica e salva", exact: true })
    .click();
  await dialog.waitFor({ state: "hidden" });
  await page.goto(`${base}/progetti/${id}#ticket`);
  await page
    .getByRole("button", { name: "Associa progetto al ticketing", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "GitHub", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Sistema di ticketing", { exact: true }).click();
  await expect(
    page.getByRole("option", { name: "GitLab browser", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("option", { name: "GitHub browser", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "Repository GitHub", exact: true })
    .click();
  await page
    .getByPlaceholder("Cerca repository GitHub", { exact: true })
    .fill("github-repo");
  await page
    .getByRole("option", { name: "fixture/github-repo", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "Repository GitHub", exact: true }),
  ).toContainText("fixture/github-repo");
  const linkingGithub = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `/api/projects/${id}/ticketing`,
  );
  await dialog.getByRole("button", { name: "Collega", exact: true }).click();
  const githubLinked = await linkingGithub;
  assert.equal(githubLinked.status(), 200, await githubLinked.text());
  await dialog.waitFor({ state: "hidden" });
  const github = page.getByRole("region", {
    name: "Ticket di GitHub browser",
    exact: true,
  });
  await expect(
    github.getByText("GitHub issue 1", { exact: true }),
  ).toBeVisible();
  await github
    .getByPlaceholder("Cerca nei titoli dei ticket", { exact: true })
    .fill("issue 23");
  await expect(
    github.getByText("GitHub issue 23", { exact: true }),
  ).toBeVisible();
  await expect(
    github
      .getByRole("row")
      .filter({ hasText: "GitHub issue 23" })
      .getByRole("link", { name: "Apri in GitHub", exact: true }),
  ).toHaveAttribute(
    "href",
    "https://git-fixture:9443/github/browser/fixture/github-repo/issues/23",
  );
  await github
    .getByPlaceholder("Cerca nei titoli dei ticket", { exact: true })
    .fill("");
  await github
    .getByRole("button", { name: "Stato del ticket", exact: true })
    .click();
  await page.getByRole("option", { name: "Closed", exact: true }).click();
  await expect(
    github.getByText("GitHub issue 21", { exact: true }),
  ).toBeVisible();
  for (const mode of ["light", "dark"] as const) {
    await setColorMode(page, mode);
    await page.screenshot({
      path: `.data/test-artifacts/github-ticketing-${mode}.png`,
      fullPage: true,
    });
  }
  await page.setViewportSize({ width: 375, height: 812 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );
  await page.screenshot({
    path: ".data/test-artifacts/github-ticketing-mobile.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
}
