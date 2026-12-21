import assert from "node:assert/strict";
import { expect, type Page, type APIRequestContext } from "@playwright/test";
import sharp from "sharp";

export async function verifyLogo(page: Page, resource: string) {
  const organization = resource.startsWith("/organizations/");
  const route = organization ? "/settings" : resource;
  const photo = "/api" + resource + "/photo";
  const api = page.request;
  const editor = organization
    ? page.locator("main")
    : page.getByRole("dialog", { name: /Modifica (cliente|progetto)/ });
  const action = (name: string) =>
    editor.getByRole("button", { name, exact: true });
  const picker = editor.getByLabel("Logo", { exact: true });
  const area = editor.getByLabel(/^Area di ritaglio/);
  const canvas = area.locator("canvas");
  const image = async () => {
    const r = await api.get(photo);
    assert.equal(r.status(), 200);
    assert.equal(r.headers()["content-type"], "image/webp");
    return r.body();
  };
  async function edit(exists: boolean) {
    await page.goto(route);
    if (!organization)
      await page
        .getByRole("button", { name: "Modifica dati", exact: true })
        .click();
    await expect(
      action(exists ? "Sostituisci immagine" : "Carica immagine"),
    ).toBeEnabled();
  }
  async function save(method: "PUT" | "DELETE") {
    const result = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === photo && r.request().method() === method,
      { timeout: 10000 },
    );
    await action("Salva modifiche").click();
    assert.equal((await result).status(), 200);
    if (organization)
      await expect(
        page.getByText("Impostazioni salvate.", { exact: true }),
      ).toBeVisible();
    else await expect(editor).toHaveCount(0);
  }
  const file = {
    name: "logo.png",
    mimeType: "image/png",
    buffer: await sharp({
      create: { width: 400, height: 200, channels: 3, background: "#ff0000" },
    })
      .composite([
        {
          input: {
            create: {
              width: 200,
              height: 200,
              channels: 3,
              background: "#00ff00",
            },
          },
          top: 0,
          left: 200,
        },
      ])
      .png()
      .toBuffer(),
  };
  async function choose() {
    await picker.setInputFiles(file);
    await expect(canvas).toHaveJSProperty("width", 400);
  }
  await edit(false);
  // Discarding a local file cannot create or delete a stored image.
  await choose();
  await action("Rimuovi immagine").click();
  await expect(canvas).toHaveCount(0);
  assert.equal((await api.get(photo)).status(), 404);
  await choose();
  for (let i = 0; i < 10; i++) await area.press("+");
  for (let i = 0; i < 6; i++) await area.press("Shift+ArrowLeft");
  await expect(canvas).toHaveJSProperty("width", 200);
  await save("PUT");
  const right = await image();
  const meta = await sharp(right).metadata();
  assert.deepEqual([meta.width, meta.height], [200, 100]);
  const green = await sharp(right).stats();
  assert.ok(green.channels[1]!.mean > 240 && green.channels[0]!.mean < 15);

  await edit(true);
  await expect(canvas).toHaveJSProperty("width", 200);
  await action("Ritaglia e ridimensiona").click();
  await choose();
  for (let i = 0; i < 10; i++) await area.press("+");
  for (let i = 0; i < 6; i++) await area.press("Shift+ArrowRight");
  await save("PUT");
  const left = await image();
  const red = await sharp(left).stats();
  assert.ok(red.channels[0]!.mean > 240 && red.channels[1]!.mean < 15);

  // Cancel a replacement and a removal. The stored bytes survive both.
  await edit(true);
  await choose();
  if (!organization) await action("Annulla").click();
  await edit(true);
  assert.ok(left.equals(await image()));
  const modal = page.getByRole("dialog", { name: "Rimuovi immagine" });
  await action("Rimuovi immagine").click();
  const field = modal.getByLabel("Per confermare, inserisci:");
  const remove = modal.getByRole("button", { name: "Rimuovi", exact: true });
  await field.fill("wrong");
  await expect(remove).toBeDisabled();
  await modal.getByRole("button", { name: "Annulla" }).click();
  await expect(modal).toHaveCount(0);
  await expect(canvas).toHaveJSProperty("width", 200);
  await action("Rimuovi immagine").click();
  await expect(field).toHaveValue("");
  await field.fill("RIMUOVI");
  await remove.click();
  await expect(modal).toHaveCount(0);
  await expect(canvas).toHaveCount(0);
  assert.ok(left.equals(await image()));
  await save("DELETE");
  await edit(false);
  assert.equal((await api.get(photo)).status(), 404);
  await expect(canvas).toHaveCount(0);
}

export async function verifyOrganizationLogoConflict(
  page: Page,
  other: APIRequestContext,
  id: string,
) {
  const path = "/api/organizations/" + id + "/photo";
  const revision = async () =>
    (await (await other.get("/api/organizations")).json()).find(
      (org: { id: string }) => org.id === id,
    ).revision as number;
  const png = (background: string) =>
    sharp({ create: { width: 180, height: 90, channels: 3, background } })
      .png()
      .toBuffer();
  const save = page.getByRole("button", {
    name: "Salva modifiche",
    exact: true,
  });
  const upload = async () => {
    await page.getByLabel("Logo", { exact: true }).setInputFiles({
      name: "local.png",
      mimeType: "image/png",
      buffer: await png("#ff0000"),
    });
    await expect(page.getByLabel("Anteprima immagine")).toHaveJSProperty(
      "width",
      180,
    );
    const request = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === path && r.request().method() === "PUT",
    );
    await save.click();
    return (await request).status();
  };
  await page.goto("/settings");
  await expect(
    page.getByRole("button", { name: "Carica immagine" }),
  ).toBeEnabled();
  // The editor still holds the old revision when the other session saves.
  const concurrent = await other.put(path + "?revision=" + (await revision()), {
    headers: {
      "content-type": "image/png",
      Origin: new URL(page.url()).origin,
    },
    data: await png("#00ff00"),
  });
  assert.equal(concurrent.status(), 200);
  const previous = await (await other.get(path)).body();
  const profile = async () =>
    (await (await other.get("/api/admin/overview")).json()).settings;
  const before = await profile();
  await page
    .getByLabel("Descrizione", { exact: true })
    .fill("Organization edited during upload");
  const result = await upload();
  assert.equal(result, 409);
  await expect(page.getByLabel("Descrizione", { exact: true })).toHaveValue(
    "Organization edited during upload",
  );
  await expect(page.getByText(/I dati sono stati modificati/)).toBeVisible();
  await expect(save).toBeEnabled();
  assert.deepEqual(
    await profile(),
    before,
    "A rejected logo must not save the text",
  );
  assert.deepEqual(await (await other.get(path)).body(), previous);
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Sostituisci immagine" }),
  ).toBeEnabled();
  const description = page.getByLabel("Descrizione", { exact: true });
  await expect(description).toHaveValue(before.description);
  await description.fill("Combined save");
  const name = page.getByLabel("Nome", { exact: true });
  await name.fill("New access name");
  const writes: string[] = [];
  page.on("request", (r) => {
    if (
      ["PATCH", "PUT", "DELETE"].includes(r.method()) &&
      [path, "/api/admin/settings"].includes(new URL(r.url()).pathname)
    )
      writes.push(r.method());
  });
  assert.equal(await upload(), 200);
  await expect(save).toBeEnabled();
  assert.deepEqual(writes, ["PUT"]);
  assert.deepEqual(await profile(), {
    ...before,
    name: "New access name",
    description: "Combined save",
  });
  const stored = await (await other.get(path)).body();
  assert.ok(!previous.equals(stored));
  await page.reload();
  await expect(description).toHaveValue("Combined save");
  await expect(name).toHaveValue("New access name");
  await expect(save).toBeEnabled();
  const committed = await revision();
  await page
    .getByLabel("Descrizione", { exact: true })
    .fill("Organization after logo update");
  const settings = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/admin/settings") &&
      r.request().method() === "PATCH",
  );
  await save.click();
  assert.equal((await settings).status(), 200);
  await expect(save).toBeEnabled();
  assert.equal(await revision(), committed);
  assert.deepEqual(await (await other.get(path)).body(), stored);
  await description.fill("Removed logo");
  await page.getByRole("button", { name: "Rimuovi immagine" }).click();
  const confirm = page.getByRole("dialog", { name: "Rimuovi immagine" });
  await confirm.getByLabel("Per confermare, inserisci:").fill("RIMUOVI");
  await confirm.getByRole("button", { name: "Rimuovi", exact: true }).click();
  await expect(confirm).toHaveCount(0);
  const removed = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === path && r.request().method() === "DELETE",
  );
  await save.click();
  assert.equal((await removed).status(), 200);
  await expect(save).toBeEnabled();
  assert.deepEqual(writes, ["PUT", "PATCH", "DELETE"]);
  await page.reload();
  await expect(description).toHaveValue("Removed logo");
  assert.equal((await other.get(path)).status(), 404);
}
