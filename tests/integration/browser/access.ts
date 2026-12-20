import assert from "node:assert/strict";
import type { Page } from "@playwright/test";
import { setColorMode } from "../../support/color-mode";

// Check the server-rendered controls while the client cannot handle submits.
// Only synthetic cookies cross into this fresh context. Never type a secret.
export async function verifyIdentityBeforeHydration(page: Page) {
  const browser = page.context().browser();
  assert.ok(browser);
  const context = await browser.newContext({ javaScriptEnabled: false });
  try {
    await context.addCookies(await page.context().cookies(page.url()));
    const fresh = await context.newPage();
    const url = new URL(page.url());
    await fresh.goto(url.href);
    assert.equal(new URL(fresh.url()).pathname, url.pathname);
    const form = fresh
      .locator("form")
      .filter({ has: fresh.locator('input[type="password"]') });
    assert.equal(await form.count(), 1);
    assert.equal(
      await form.locator("input:enabled").count(),
      0,
      url.pathname + " editable before hydration",
    );
    assert.ok(
      await form.locator('button[type="submit"]').isDisabled(),
      url.pathname + " submittable before hydration",
    );
  } finally {
    await context.close();
  }
}

export async function verifyAccessBrowser(
  admin: Page,
  member: Page,
  base: string,
) {
  const request = admin.context().request;
  const headers = { Origin: base };
  const client = await (
    await request.post(base + "/api/clients", {
      headers,
      data: { name: "Role browser fixture", description: "" },
    })
  ).json();
  const project = await (
    await request.post(base + "/api/projects", {
      headers,
      data: {
        clientId: client.id,
        name: "Role browser project",
        description: "",
      },
    })
  ).json();
  await admin.goto(base + "/users");
  const row = admin
    .getByRole("table", { name: "Utenti", exact: true })
    .getByRole("row")
    .filter({ hasText: "luca@example.test" });
  await row.getByRole("button", { name: "Ruoli", exact: true }).click();
  let dialog = admin.getByRole("dialog", { name: /Ruoli di/ });
  await dialog
    .getByRole("button", { name: "Ruoli assegnati", exact: true })
    .click();
  assert.equal(await admin.getByRole("option").count(), 5);
  await admin
    .getByRole("option", { name: "Amministratore di progetto", exact: true })
    .click();
  await admin.keyboard.press("Escape");
  await dialog
    .getByRole("button", { name: "Progetti amministrati", exact: true })
    .click();
  await admin
    .getByRole("option", {
      name: "Role browser fixture · Role browser project",
      exact: true,
    })
    .click();
  await admin.keyboard.press("Escape");
  assert.equal(await dialog.getByRole("checkbox").count(), 0);
  assert.equal(
    await admin
      .getByRole("columnheader", { name: "Eccezioni personali", exact: true })
      .count(),
    0,
  );
  await dialog
    .getByRole("button", { name: "Salva ruoli", exact: true })
    .click();
  const confirmation = admin.getByRole("dialog", {
    name: "Confermare le modifiche ai ruoli?",
    exact: true,
  });
  const waitForSave = () =>
    admin.waitForResponse(
      (response) =>
        response.url().includes("/roles") &&
        response.request().method() === "PUT",
    );
  const savedRoles = waitForSave();
  await confirmation
    .getByRole("button", { name: "Conferma modifica", exact: true })
    .click();
  const saved = await savedRoles;
  assert.equal(saved.status(), 200, await saved.text());
  assert.ok(
    saved.request().postDataJSON().projectAdminIds.includes(project.id),
    "Selected project is included in role assignment",
  );
  await dialog.waitFor({ state: "hidden" });
  const assignedAccess = await member
    .context()
    .request.get(base + `/api/projects/${project.id}`);
  assert.equal(assignedAccess.status(), 200, await assignedAccess.text());
  for (const mode of ["light", "dark"] as const) {
    await setColorMode(admin, mode);
    await row.getByRole("button", { name: "Ruoli", exact: true }).click();
    dialog = admin.getByRole("dialog", { name: /Ruoli di/ });
    await dialog.waitFor();
    await admin.screenshot({
      path: `.data/test-artifacts/fixed-roles-${mode}.png`,
      fullPage: true,
      animations: "disabled",
    });
    await dialog.getByRole("button", { name: "Annulla", exact: true }).click();
  }
  await admin.setViewportSize({ width: 360, height: 800 });
  await row.getByRole("button", { name: "Ruoli", exact: true }).click();
  dialog = admin.getByRole("dialog", { name: /Ruoli di/ });
  const bounds = await dialog.boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 360);
  await dialog
    .getByRole("button", { name: "Ruoli assegnati", exact: true })
    .click();
  await admin
    .getByRole("option", { name: "Amministratore di progetto", exact: true })
    .click();
  await admin.keyboard.press("Escape");
  await dialog
    .getByRole("button", { name: "Salva ruoli", exact: true })
    .click();
  const revocation = waitForSave();
  await confirmation
    .getByRole("button", { name: "Conferma modifica", exact: true })
    .click();
  const revoked = await revocation;
  assert.equal(revoked.status(), 200, await revoked.text());
  assert.ok(
    !revoked.request().postDataJSON().projectAdminIds.includes(project.id),
  );
  await dialog.waitFor({ state: "hidden" });
  const revokedResponse = await member
    .context()
    .request.get(base + `/api/projects/${project.id}`);
  assert.ok(
    [403, 404].includes(revokedResponse.status()),
    await revokedResponse.text(),
  );
  const target = (
    await (await member.context().request.get(base + "/api/identity")).json()
  ).user;
  const assignments = await (
    await request.get(base + `/api/admin/people/${target.id}/roles`)
  ).json();
  assert.ok(!assignments.assignments.projectAdminIds.includes(project.id));
  assert.ok(
    !assignments.assignments.projectParticipantIds.includes(project.id),
  );
  await admin.setViewportSize({ width: 1440, height: 1000 });
}
