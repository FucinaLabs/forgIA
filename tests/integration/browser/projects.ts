import type { BrowserDiagnostics } from "../../support/browser-diagnostics";
import { verifyInterviewsBrowser } from "./interviews";
import { verifyRepositoriesBrowser } from "./repositories";
import { verifyTicketingBrowser } from "./ticketing";
import assert from "node:assert/strict";
import { expect, type Page } from "@playwright/test";
import { setColorMode } from "../../support/color-mode";
export async function verifyProjectsBrowser(
  admin: Page,
  member: Page,
  base: string,
  diagnostics: BrowserDiagnostics,
) {
  const api = admin.context().request;
  const headers = { Origin: base };
  const user = (
    await (await member.context().request.get(base + "/api/identity")).json()
  ).user;
  const client = await (
    await api.post(base + "/api/clients", {
      headers,
      data: { name: "Project roles browser", description: "" },
    })
  ).json();
  await admin.goto(base + `/clients/${client.id}#projects`);
  await expect(
    admin.getByRole("table", { name: "Elenco progetti" }),
  ).toBeVisible();
  await expect(
    admin.getByRole("button", { name: "Cambia progetto", exact: true }),
  ).toHaveCount(0);
  const project = await (
    await api.post(base + "/api/projects", {
      headers,
      data: {
        clientId: client.id,
        name: "Project roles browser",
        description: "",
      },
    })
  ).json();
  await admin.reload();
  await expect(
    admin.getByRole("button", { name: "Cambia progetto", exact: true }),
  ).toHaveCount(0);
  // Return follows the list used to open the project, including refresh and new tabs.
  await admin.goto(base + "/projects");
  await admin
    .getByRole("table", { name: "Elenco progetti", exact: true })
    .getByRole("link", { name: "Project roles browser", exact: true })
    .and(admin.locator('a[href^="/projects/"]'))
    .click();
  await expect(
    admin.getByRole("button", { name: "Cambia progetto", exact: true }),
  ).toBeVisible();
  await expect(
    admin.getByRole("link", { name: "Torna ai progetti", exact: true }),
  ).toHaveAttribute("href", "/projects");
  await admin
    .getByRole("navigation", { name: "Navigazione principale", exact: true })
    .getByRole("link", { name: "Repository", exact: true })
    .click();
  await admin.reload();
  await admin
    .getByRole("link", { name: "Torna ai progetti", exact: true })
    .click();
  await expect(admin).toHaveURL(base + "/projects");
  await setColorMode(admin, "dark");
  await admin.setViewportSize({ width: 390, height: 900 });
  await admin.goto(base + `/clients/${client.id}#projects`);
  await admin
    .getByRole("table", { name: "Elenco progetti", exact: true })
    .getByRole("link", { name: "Project roles browser", exact: true })
    .and(admin.locator('a[href^="/projects/"]'))
    .click();
  await expect(admin).toHaveURL(base + `/projects/${project.id}?from=client`);
  await admin
    .getByRole("navigation", { name: "Navigazione principale", exact: true })
    .getByRole("link", { name: "Repository", exact: true })
    .click();
  await admin.reload();
  await expect(
    admin.getByRole("link", { name: "Torna al cliente", exact: true }),
  ).toHaveAttribute("href", `/clients/${client.id}#projects`);
  const tab = await admin.context().newPage();
  await tab.goto(admin.url());
  await expect(
    tab.getByRole("link", { name: "Torna al cliente", exact: true }),
  ).toHaveAttribute("href", `/clients/${client.id}#projects`);
  await tab.goto(base + `/projects/${project.id}`);
  await expect(
    tab.getByRole("link", { name: "Torna ai progetti", exact: true }),
  ).toHaveAttribute("href", "/projects");
  await tab.close();
  await admin
    .getByRole("link", { name: "Torna al cliente", exact: true })
    .click();
  await expect(admin).toHaveURL(base + `/clients/${client.id}#projects`);
  await admin.goBack();
  await expect(
    admin.getByRole("link", { name: "Torna al cliente", exact: true }),
  ).toBeVisible();
  assert.ok(
    await admin.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await admin.screenshot({
    path: ".data/test-artifacts/project-return-client-dark.png",
    fullPage: true,
  });
  await admin.setViewportSize({ width: 1440, height: 1050 });
  await setColorMode(admin, "light");
  await admin.goto(base + "/projects");
  const projectTable = admin.getByRole("table", { name: "Elenco progetti" });
  await projectTable
    .getByRole("link", { name: "Project roles browser", exact: true })
    .and(admin.locator('a[href^="/projects/"]'))
    .waitFor();
  const widths = async () =>
    projectTable
      .getByRole("columnheader")
      .evaluateAll((headers) =>
        headers.map((header) => header.getBoundingClientRect().width),
      );
  const activeWidths = await widths();
  for (const state of ["Archiviati", "Cestino", "Attivi"]) {
    await admin
      .getByRole("tab", { name: new RegExp(`^${state}\\s+\\d+$`) })
      .click();
    const actualWidths = await widths();
    assert.equal(actualWidths.length, activeWidths.length);
    actualWidths.forEach((width, index) =>
      assert.ok(Math.abs(width - activeWidths[index]!) < 1),
    );
  }
  const detail = await (
    await api.get(base + `/api/projects/${project.id}`)
  ).json();
  assert.equal(
    (
      await api.post(base + `/api/projects/${project.id}/people/add`, {
        headers,
        data: { revision: detail.revision, personId: user.id },
      })
    ).status(),
    200,
  );
  await admin.goto(base + `/projects/${project.id}#participants`);
  const row = admin.getByRole("row").filter({ hasText: user.email });
  await row.getByText("Partecipante", { exact: true }).waitFor();
  assert.equal(
    await admin
      .getByRole("columnheader", { name: "Accesso", exact: true })
      .count(),
    0,
  );
  assert.equal(
    await admin
      .getByRole("heading", { name: "Permessi del progetto", exact: true })
      .count(),
    0,
  );
  await member.goto(base + `/projects/${project.id}`);
  await member
    .getByRole("heading", { name: "Panoramica", exact: true, level: 1 })
    .waitFor();
  assert.equal(
    await member
      .getByRole("button", { name: "Modifica dati", exact: true })
      .count(),
    0,
  );
  const projectUrl = base + "/api/projects/" + project.id;
  const exclude = row.getByRole("button", {
    name: `Escludi ${user.name} dal progetto`,
  });
  await exclude.click();
  const confirmation = admin.getByRole("dialog", {
    name: "Escludi dal progetto",
  });
  await confirmation.getByRole("button", { name: "Annulla" }).click();
  await expect(confirmation).toHaveCount(0);
  assert.equal((await member.context().request.get(projectUrl)).status(), 200);
  await exclude.click();
  await confirmation
    .getByRole("button", { name: "Escludi dal progetto" })
    .click();
  await expect(confirmation).toHaveCount(0);
  await admin.reload();
  await expect(row.getByText("Escluso", { exact: true })).toBeVisible();
  assert.equal((await member.context().request.get(projectUrl)).status(), 403);
  const excluded = await (await api.get(projectUrl)).json();
  for (const action of ["add", "exclude"]) {
    assert.equal(
      (
        await api.post(projectUrl + "/people/" + action, {
          headers,
          data: { personId: user.id, revision: excluded.revision },
        })
      ).status(),
      409,
    );
  }
  assert.equal((await member.context().request.get(projectUrl)).status(), 403);
  await row
    .getByRole("button", { name: `Riammetti ${user.name} nel progetto` })
    .click();
  const readmit = admin.getByRole("dialog", { name: "Riammetti nel progetto" });
  await readmit.getByRole("button", { name: "Riammetti nel progetto" }).click();
  await expect(readmit).toHaveCount(0);
  await admin.reload();
  await expect(row.getByText("Partecipante", { exact: true })).toBeVisible();
  const restored = await (
    await member.context().request.get(projectUrl)
  ).json();
  assert.equal(restored.participant, true);
  assert.equal(restored.isProjectAdmin, false);
  assert.ok(!restored.capabilities.includes("project.update"));
  await row
    .getByRole("button", {
      name: `Nomina amministratore ${user.name}`,
      exact: true,
    })
    .click();
  const modal = admin.getByRole("dialog", {
    name: "Nomina amministratore del progetto",
    exact: true,
  });
  await modal
    .getByRole("button", {
      name: "Nomina amministratore del progetto",
      exact: true,
    })
    .click();
  await modal.waitFor({ state: "hidden" });
  await row.getByText("Amministratore del progetto", { exact: true }).waitFor();
  await member.reload();
  assert.ok(
    (
      await (
        await member.context().request.get(base + `/api/projects/${project.id}`)
      ).json()
    ).capabilities.includes("project.update"),
  );
  await admin.goto(base + `/projects/${project.id}`);
  await verifyRepositoriesBrowser(admin, base, project.id);
  await admin.getByRole("link", { name: "Knowledge", exact: true }).click();
  await expect(
    admin.getByRole("heading", { name: "Knowledge", exact: true, level: 1 }),
  ).toBeVisible();
  await admin
    .getByRole("button", { name: "Aggiungi documento", exact: true })
    .click();
  const knowledgeDialog = admin.getByRole("dialog", {
    name: "Nuovo documento",
    exact: true,
  });
  await expect(knowledgeDialog).toBeVisible();
  await knowledgeDialog.getByLabel("Categoria", { exact: true }).click();
  await expect(
    admin.getByRole("option", { name: "Architettura", exact: true }),
  ).toBeVisible();
  await admin.keyboard.press("Escape");
  await knowledgeDialog
    .getByRole("button", { name: "Annulla", exact: true })
    .click();
  await knowledgeDialog.waitFor({ state: "hidden" });
  await verifyTicketingBrowser(admin, base, project.id, diagnostics);
  const state = await (
    await api.get(base + `/api/admin/people/${user.id}/roles`)
  ).json();
  assert.equal(
    (
      await api.put(base + `/api/admin/people/${user.id}/roles`, {
        headers,
        data: {
          ...state.assignments,
          projectAdminIds: [],
          projectParticipantIds: [],
        },
      })
    ).status(),
    200,
  );
  await admin.goto(base + "/users");
  await verifyInterviewsBrowser(admin, base);
}
