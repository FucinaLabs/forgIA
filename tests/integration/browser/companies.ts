import { verifyPaletteSwitch } from "./navigation";
import sharp from "sharp";
import { setColorMode } from "../../support/color-mode";
import assert from "node:assert/strict";
import { expect, type Page } from "@playwright/test";
export async function verifyCompaniesBrowser(
  page: Page,
  member: Page,
  base: string,
) {
  const first = (
    await (await page.context().request.get(base + "/api/identity")).json()
  ).companyId;
  await page.goto(base + "/");
  await page
    .locator("header")
    .getByRole("button", { name: "Cambia organizzazione", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Crea organizzazione", exact: true })
    .click();
  const createDialog = page.getByRole("dialog", {
    name: "Crea organizzazione",
    exact: true,
  });
  await createDialog
    .getByLabel("Nome", { exact: true })
    .fill("Azienda browser B");
  await createDialog
    .getByLabel("Descrizione", { exact: true })
    .fill("Descrizione dell'azienda browser");
  await createDialog.getByLabel("Logo", { exact: true }).setInputFiles({
    name: "company.png",
    mimeType: "image/png",
    buffer: await sharp({
      create: { width: 320, height: 160, channels: 3, background: "#176b58" },
    })
      .composite([
        {
          input: Buffer.from(
            '<svg width="320" height="160"><rect width="160" height="160" fill="#ff0000"/></svg>',
          ),
        },
      ])
      .png()
      .toBuffer(),
  });
  const crop = createDialog.getByLabel(
    "Area di ritaglio: trascina per spostare, usa la rotella per lo zoom",
    { exact: true },
  );
  await crop.waitFor();
  await crop.focus();
  await crop.press("+");
  const beforePan = await createDialog
    .locator("canvas")
    .evaluate((el) => el.toDataURL());
  const box = await crop.boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, {
    steps: 5,
  });
  await page.mouse.up();
  assert.equal(await createDialog.getByRole("slider").count(), 0);
  assert.notEqual(
    await createDialog.locator("canvas").evaluate((el) => el.toDataURL()),
    beforePan,
  );
  await page.screenshot({
    path: ".data/test-artifacts/company-create-crop.png",
    fullPage: true,
  });
  await createDialog
    .getByRole("button", { name: "Crea organizzazione", exact: true })
    .click();
  await page.waitForURL(base + "/settings");
  await page
    .locator("header")
    .getByRole("link", { name: "Azienda browser B", exact: true })
    .waitFor();
  await page.locator('header img[src^="blob:"]').waitFor();
  await page
    .getByLabel("Descrizione", { exact: true })
    .fill("Descrizione aggiornata dal browser");
  await page
    .getByRole("button", { name: "Salva modifiche", exact: true })
    .click();
  await page.getByText("Impostazioni salvate.", { exact: true }).waitFor();
  const companyIdentity = await (
    await page.context().request.get(base + "/api/identity")
  ).json();
  const uploaded = await page
    .context()
    .request.get(base + `/api/companies/${companyIdentity.companyId}/photo`);
  const metadata = await sharp(await uploaded.body()).metadata();
  assert.ok(metadata.width! < 320);
  assert.ok(Math.abs(metadata.width! / metadata.height! - 2) < 0.03);
  // Fixture membership; existing-account invitations remain covered in API tests.
  assert.equal(
    (
      await page
        .context()
        .request.post(
          base + `/api/companies/${companyIdentity.companyId}/members`,
          {
            headers: { Origin: base },
            data: { email: "luca@example.test", isAdmin: true },
          },
        )
    ).status(),
    200,
  );
  await page.goto(base + "/users");
  assert.equal(
    await page
      .getByRole("heading", { name: "Aggiungi account esistente", exact: true })
      .count(),
    0,
  );
  assert.equal(
    await page
      .getByRole("link", { name: "Organizzazioni", exact: true })
      .count(),
    0,
  );
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.screenshot({
    path: ".data/test-artifacts/navigation-wide-light.png",
    fullPage: true,
  });
  if (viewport) await page.setViewportSize(viewport);
  await page.screenshot({
    path: ".data/test-artifacts/companies-management-light.png",
    fullPage: true,
  });
  await setColorMode(page, "dark");
  await page.locator("html.dark").waitFor();
  await page.screenshot({
    path: ".data/test-artifacts/companies-management-dark.png",
    fullPage: true,
  });
  const companySelect = page
    .locator("header")
    .getByRole("button", { name: "Cambia organizzazione", exact: true });
  await companySelect.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("dialog", { name: "Cambia organizzazione" }).waitFor();
  const companyBlockBox = await companySelect.locator("..").boundingBox();
  const companyMenuBox = await page
    .getByRole("dialog", { name: "Cambia organizzazione" })
    .boundingBox();
  assert.ok(companyBlockBox && companyMenuBox);
  assert.ok(Math.abs(companyMenuBox.x - companyBlockBox.x) < 2);
  assert.ok(companyMenuBox.y >= companyBlockBox.y + companyBlockBox.height);
  await page.keyboard.press("Escape");
  await page
    .getByRole("dialog", { name: "Cambia organizzazione" })
    .waitFor({ state: "hidden" });
  assert.equal(
    await companySelect.evaluate(
      (element) => document.activeElement === element,
    ),
    true,
  );
  await setColorMode(page, "light");
  const selectOrganization = async (target: Page, name: string) => {
    const selector = target
      .locator("header")
      .getByRole("button", { name: "Cambia organizzazione", exact: true });
    await selector.click();
    await target
      .getByRole("dialog", { name: "Cambia organizzazione" })
      .getByRole("button", { name, exact: true })
      .click();
    await target.waitForURL(base + "/");
    try {
      await target
        .locator("header")
        .getByRole("link", { name, exact: true })
        .waitFor();
    } catch (error) {
      await target.screenshot({
        path: ".data/test-artifacts/navigation-switch-error.png",
        fullPage: true,
      });
      throw error;
    }
  };
  await selectOrganization(page, "Azienda browser B");
  const b = (
    await (await page.context().request.get(base + "/api/identity")).json()
  ).companyId;
  assert.notEqual(b, first);
  await page.goto(base + "/clients");
  assert.ok(!(await page.content()).includes("Cliente browser rinominato"));
  await page.reload();
  assert.equal(
    (await (await page.context().request.get(base + "/api/identity")).json())
      .companyId,
    b,
  );
  await member.goto(base + "/");
  await selectOrganization(member, "Azienda browser B");
  assert.equal(
    await member
      .getByRole("link", { name: "Organizzazioni", exact: true })
      .count(),
    0,
  );
  await member.goto(base + "/users");
  await member.getByRole("heading", { name: "Utenti", exact: true }).waitFor();
  assert.equal(
    await member
      .getByRole("button", { name: "Nomina amministratore", exact: true })
      .count(),
    0,
  );
  await member.screenshot({
    path: ".data/test-artifacts/company-mobile.png",
    fullPage: true,
  });
  assert.ok(
    await member.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await member
    .getByRole("table", { name: "Utenti", exact: true })
    .getByRole("row")
    .filter({ hasText: "luca@example.test" })
    .getByRole("button", { name: "Ruoli", exact: true })
    .click();
  const roleDraft = member.getByRole("dialog", { name: /Ruoli di/ });
  assert.equal(
    (
      await page.context().request.post(base + `/api/companies/${b}/members`, {
        headers: { Origin: base },
        data: { email: "luca@example.test", isAdmin: false },
      })
    ).status(),
    200,
  );
  const deniedRole = member.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith("/roles") &&
      new URL(response.url()).pathname.startsWith("/api/admin/people/") &&
      response.request().method() === "PUT",
  );
  await roleDraft
    .getByRole("button", { name: "Salva ruoli", exact: true })
    .click();
  await member
    .getByRole("dialog", {
      name: "Confermare le modifiche ai ruoli?",
      exact: true,
    })
    .getByRole("button", { name: "Conferma modifica", exact: true })
    .click();
  assert.equal((await deniedRole).status(), 403);
  await member.waitForURL(base + "/");
  await roleDraft.waitFor({ state: "hidden" });
  assert.equal(
    await member.getByRole("link", { name: "Utenti", exact: true }).count(),
    0,
  );
  assert.equal(
    (
      await page.context().request.post(base + `/api/companies/${b}/members`, {
        headers: { Origin: base },
        data: { email: "luca@example.test", isAdmin: true },
      })
    ).status(),
    200,
  );
  const original = (
    await (await page.context().request.get(base + "/api/companies")).json()
  ).find((c: { id: string }) => c.id === first).name;
  await selectOrganization(member, original);
  await selectOrganization(page, original);
  // An already open tab must keep its writes in the company where its form was opened.
  const oldTab = await page.context().newPage();
  try {
    await oldTab.goto(base + "/clients");
    await oldTab
      .getByRole("button", { name: "Nuovo cliente", exact: true })
      .click();
    await oldTab
      .getByRole("dialog")
      .getByLabel("Nome", { exact: true })
      .fill("Bozza nella prima azienda");
    await selectOrganization(page, "Azienda browser B");
    const write = oldTab.waitForRequest(
      (r) =>
        r.method() === "POST" && new URL(r.url()).pathname === "/api/clients",
    );
    await oldTab
      .getByRole("button", { name: "Crea cliente", exact: true })
      .click();
    assert.equal((await write).headers()["x-forgia-organization"], first);
    await oldTab.waitForURL(/\/clients\/[a-f0-9-]+$/);
    const id = new URL(oldTab.url()).pathname.split("/").at(-1)!;
    const api = page.context().request;
    assert.equal(
      (
        await api.get(`${base}/api/clients/${id}`, {
          headers: { "x-forgia-company": b },
        })
      ).status(),
      404,
    );
    const firstHeaders = { Origin: base, "x-forgia-company": first };
    for (const action of ["delete", "purge"]) {
      const client = await (
        await api.get(`${base}/api/clients/${id}`, { headers: firstHeaders })
      ).json();
      assert.equal(
        (
          await api.post(`${base}/api/clients/${id}/${action}`, {
            headers: firstHeaders,
            data: { revision: client.revision },
          })
        ).status(),
        200,
      );
    }
    await page.reload();
    await page
      .locator("header")
      .getByRole("link", { name: "Azienda browser B", exact: true })
      .waitFor();
  } finally {
    await oldTab.close();
  }
  await verifyPaletteSwitch(page, base, original);
  const navHeaders = { Origin: base, "x-forgia-company": b };
  const navClient = await (
    await page.context().request.post(base + "/api/clients", {
      headers: navHeaders,
      data: { name: "Cliente navigazione B", description: "" },
    })
  ).json();
  const navProject = await (
    await page.context().request.post(base + "/api/projects", {
      headers: navHeaders,
      data: {
        name: "Progetto navigazione B",
        description: "",
        clientId: navClient.id,
      },
    })
  ).json();
  await page.goto(`${base}/projects/${navProject.id}`);
  const trail = page.getByRole("navigation", {
    name: "Percorso corrente",
    exact: true,
  });
  try {
    await trail
      .getByRole("link", { name: "Progetto navigazione B", exact: true })
      .waitFor();
  } catch (error) {
    await page.screenshot({
      path: ".data/test-artifacts/navigation-deep-link-error.png",
      fullPage: true,
    });
    throw error;
  }

  await trail
    .getByRole("link", { name: "Cliente navigazione B", exact: true })
    .waitFor();
  for (const kind of ["cliente", "progetto"]) {
    const button = trail.getByRole("button", {
      name: `Cambia ${kind}`,
      exact: true,
    });
    await button.click();
    const menu = page.getByRole("dialog", {
      name: `Cambia ${kind}`,
      exact: true,
    });
    await menu.waitFor();
    const blockBox = await button.locator("..").boundingBox();
    const menuBox = await menu.boundingBox();
    assert.ok(blockBox && menuBox);
    const viewportWidth = page.viewportSize()!.width;
    const expectedX = Math.max(
      16,
      Math.min(blockBox.x, viewportWidth - 16 - menuBox.width),
    );
    assert.ok(Math.abs(menuBox.x - expectedX) < 2);
    assert.ok(menuBox.y >= blockBox.y + blockBox.height);
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
  }
  assert.equal(
    (await (await page.context().request.get(base + "/api/identity")).json())
      .companyId,
    b,
  );
  await page.reload();
  await trail
    .getByRole("link", { name: "Progetto navigazione B", exact: true })
    .waitFor();
  await trail
    .getByRole("link", { name: "Cliente navigazione B", exact: true })
    .click();
  await page.waitForURL(new RegExp(`/clients/${navClient.id}$`));
  assert.equal(await trail.getByText("Sezione", { exact: true }).count(), 0);
  await page
    .getByRole("navigation", { name: "Navigazione principale", exact: true })
    .getByRole("link", { name: "Progetti", exact: true })
    .click();
  await expect(
    trail.getByRole("button", { name: "Cambia progetto", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("link", { name: "Progetto navigazione B", exact: true })
    .click();
  await trail
    .getByRole("link", { name: "Progetto navigazione B", exact: true })
    .waitFor();
  await setColorMode(page, "dark");
  await page.screenshot({
    path: ".data/test-artifacts/navigation-project-dark.png",
    fullPage: true,
  });
  await setColorMode(page, "light");
  await member.goto(`${base}/projects/${navProject.id}`);
  await member
    .getByRole("navigation", { name: "Percorso corrente", exact: true })
    .getByRole("link", { name: "Progetto navigazione B", exact: true })
    .waitFor();
  assert.ok(
    await member.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await member.screenshot({
    path: ".data/test-artifacts/navigation-project-mobile.png",
    fullPage: true,
  });
  await selectOrganization(member, original);
  await selectOrganization(page, original);
  // Accept an invitation to another company while keeping the existing account and verified MFA.
  const api = page.context().request;
  const c = await (
    await api.post(base + "/api/companies", {
      headers: { Origin: base },
      data: { name: "Azienda invito C" },
    })
  ).json();
  const invitation = await (
    await api.post(base + "/api/invitations", {
      headers: { Origin: base, "x-forgia-company": c.id },
      data: { email: "luca@example.test", delivery: "link" },
    })
  ).json();
  const previous = await (
    await member.context().request.get(base + "/api/identity")
  ).json();
  await member.goto(invitation.link);
  await member
    .getByRole("button", { name: "Accetta invito e continua", exact: true })
    .click();
  await member.waitForURL(base + "/");
  const accepted = await (
    await member.context().request.get(base + "/api/identity")
  ).json();
  assert.equal(accepted.companyId, c.id);
  assert.equal(accepted.user.id, previous.user.id);
  assert.equal(accepted.state, "authenticated");
  await selectOrganization(member, original);
  await page.goto(base + "/users");
  await page.getByRole("heading", { name: "Utenti", exact: true }).waitFor();
}
