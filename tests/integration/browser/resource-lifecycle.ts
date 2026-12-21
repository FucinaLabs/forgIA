import assert from "node:assert/strict";
import { expect, type Page, type APIRequestContext } from "@playwright/test";
import sharp from "sharp";
import {
  button,
  dialog,
  read,
  post,
  submit,
  headers,
  menu,
  expectStatus,
} from "./resource-actions";

export async function verifyProjectEditor(
  page: Page,
  other: APIRequestContext,
  clientId: string,
) {
  await page.goto("/projects");
  await button(page, "Nuovo progetto").click();
  const create = dialog(page, "Nuovo progetto");
  await create.getByLabel("Cliente", { exact: true }).click();
  await page.getByPlaceholder("Cerca cliente").fill("orbi");
  await page.getByRole("option", { name: "Orbit", exact: true }).click();
  const name = create.getByLabel("Nome", { exact: true });
  await name.fill(" MERCURY ");
  await submit(
    page,
    button(create, "Crea progetto"),
    "POST",
    "/api/projects",
    409,
  );
  await expect(name).toHaveValue(" MERCURY ");
  await name.fill("Comet");
  await create
    .getByLabel("Descrizione", { exact: true })
    .fill("Initial description");
  await submit(
    page,
    button(create, "Crea progetto"),
    "POST",
    "/api/projects",
    201,
  );
  await page.waitForURL(/\/projects\/[a-f0-9-]+$/);
  const path = "/api" + new URL(page.url()).pathname;
  const initial = await read(other, path);
  assert.equal(initial.clientId, clientId);
  assert.equal(initial.name, "Comet");
  await expect(
    page.getByText("Initial description", { exact: true }),
  ).toBeVisible();
  const edit = dialog(page, "Modifica progetto");
  const description = edit.getByLabel("Descrizione", { exact: true });
  await button(page, "Modifica dati").click();
  await description.fill("Stale text");
  await expectStatus(
    await other.patch(path, {
      headers,
      data: {
        revision: initial.revision,
        name: "Comet",
        description: "Concurrent text",
      },
    }),
    200,
  );
  await submit(page, button(edit, "Salva modifiche"), "PATCH", path, 409);
  await expect(description).toHaveValue("Stale text");
  assert.equal((await read(other, path)).description, "Concurrent text");
  await button(edit, "Annulla").click();
  await page.reload();
  await button(page, "Modifica dati").click();
  await expect(description).toHaveValue("Concurrent text");
  await edit.getByLabel("Nome", { exact: true }).fill("Comet updated");
  await description.fill("Final text");
  const buffer = await sharp({
    create: { width: 72, height: 72, channels: 3, background: "#0ccd55" },
  })
    .png()
    .toBuffer();
  await edit
    .getByLabel("Logo", { exact: true })
    .setInputFiles({ name: "icon.png", mimeType: "image/png", buffer });
  await expect(edit.getByLabel("Anteprima immagine")).toHaveJSProperty(
    "width",
    72,
  );
  await submit(page, button(edit, "Salva modifiche"), "PUT", path + "/photo");
  await expect(edit).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("Final text", { exact: true })).toBeVisible();
  const saved = await read(other, path);
  assert.equal(saved.name, "Comet updated");
  assert.equal(saved.revision, initial.revision + 2);
  assert.equal(saved.hasPhoto, true);
  const image = await other.get(path + "/photo");
  assert.equal(image.status(), 200);
  assert.equal((await sharp(await image.body()).metadata()).format, "webp");
}

async function change(
  page: Page,
  path: string,
  action: "delete" | "restore" | "purge",
  cancel = false,
) {
  const project = path.startsWith("/api/projects/");
  const kind = project ? "progetto" : "cliente";
  const label =
    action === "restore"
      ? "Ripristina " + kind
      : action === "purge"
        ? "Elimina definitivamente"
        : "Sposta nel cestino";
  await page.goto(path.slice(4));
  if (action === "restore") await button(page, label).click();
  else await menu(page, kind, label);
  const modal = dialog(page, label);
  const confirm = button(modal, label);
  if (action !== "restore" || project) {
    const field = modal.getByLabel("Per confermare, inserisci:");
    await field.fill("wrong");
    await expect(confirm).toBeDisabled();
    await field.fill(action === "restore" ? "RIPRISTINA" : "ELIMINA");
  }
  if (cancel) await button(modal, "Annulla").click();
  else await submit(page, confirm, "POST", path + "/" + action);
  await expect(modal).toHaveCount(0);
  if (!cancel && (!project || action !== "restore"))
    await expect(page).toHaveURL(project ? "/projects" : "/clients");
  await page.reload();
}

export async function verifyTrash(
  page: Page,
  other: APIRequestContext,
  project: boolean,
) {
  const api = page.request;
  const owner = await post(
    api,
    "/api/clients",
    { name: project ? "Keeper" : "Transient", description: "" },
    201,
  );
  const parent = "/api/clients/" + owner.id;
  const path = project
    ? "/api/projects/" +
      (
        await post(
          api,
          "/api/projects",
          { name: "Transient project", description: "", clientId: owner.id },
          201,
        )
      ).id
    : parent;
  const initial = await read(other, path);
  await change(page, path, "delete", true);
  assert.deepEqual(await read(other, path), initial);
  await change(page, path, "delete");
  const trashed = await read(other, path);
  assert.equal(trashed.revision, initial.revision + 1);
  if (project) {
    assert.equal(trashed.state, "trash");
    await post(
      api,
      parent + "/delete",
      { revision: (await read(other, parent)).revision },
      409,
    );
  } else assert.ok(trashed.deletedAt);
  await post(other, path + "/purge", { revision: initial.revision }, 409);
  await change(page, path, "restore");
  const active = await read(other, path);
  assert.equal(active.revision, initial.revision + 2);
  if (project) assert.equal(active.state, "active");
  else assert.equal(active.deletedAt, null);
  await change(page, path, "delete");
  await change(page, path, "purge", true);
  assert.equal((await read(other, path)).revision, initial.revision + 3);
  await change(page, path, "purge");
  assert.equal((await other.get(path)).status(), 404);
  const list = await read(
    api,
    (project ? "/api/projects" : "/api/clients") + "?state=trash&q=Transient",
  );
  assert.equal(list.total, 0);
  if (project) assert.equal((await read(other, parent)).name, "Keeper");
}

export async function verifyProjectConflict(
  page: Page,
  other: APIRequestContext,
  path: string,
) {
  const original = await read(other, path);
  const logo = path + "/photo";
  await page.goto(path.slice(4));
  await button(page, "Modifica dati").click();
  const edit = dialog(page, "Modifica progetto");
  const description = edit.getByLabel("Descrizione", { exact: true });
  await description.fill("Rejected combined draft");
  const buffer = await sharp({
    create: { width: 60, height: 60, channels: 3, background: "#2040ef" },
  })
    .png()
    .toBuffer();
  await edit
    .getByLabel("Logo", { exact: true })
    .setInputFiles({ name: "draft.png", mimeType: "image/png", buffer });
  await expect(edit.getByLabel("Anteprima immagine")).toHaveJSProperty(
    "width",
    60,
  );
  // Pause only the browser's outgoing write. Both writes use the real API and volume.
  const competitor = await sharp(buffer).negate().png().toBuffer();
  let winning: Buffer | undefined;
  await page.route(
    "**" + logo + "?revision=*",
    async (route) => {
      try {
        const revision = (await read(other, path)).revision;
        await expectStatus(
          await other.put(logo + "?revision=" + revision, {
            headers: { ...headers, "content-type": "image/png" },
            data: competitor,
          }),
          200,
        );
        winning = await (await other.get(logo)).body();
      } finally {
        await route.continue();
      }
    },
    { times: 1 },
  );
  await submit(page, button(edit, "Salva modifiche"), "PUT", logo, 409);
  await expect(description).toHaveValue("Rejected combined draft");
  assert.ok(winning?.length);
  assert.deepEqual(await (await other.get(logo)).body(), winning);
  const after = await read(other, path);
  assert.equal(after.description, original.description);
  assert.equal(after.revision, original.revision + 1);
  await page.reload();
  await button(page, "Modifica dati").click();
  await expect(description).toHaveValue(original.description);
  await expectStatus(
    await other.put(logo + "?revision=" + after.revision, {
      headers,
      multipart: {
        name: original.name,
        description: "Invalid",
        logo: {
          name: "broken.png",
          mimeType: "image/png",
          buffer: Buffer.from("broken"),
        },
      },
    }),
    400,
  );
  assert.deepEqual(await (await other.get(logo)).body(), winning);
  assert.equal((await read(other, path)).description, original.description);
  await description.fill("Logo removed");
  await button(edit, "Rimuovi immagine").click();
  const confirm = dialog(page, "Rimuovi immagine");
  await confirm.getByLabel("Per confermare, inserisci:").fill("RIMUOVI");
  await button(confirm, "Rimuovi").click();
  await expect(confirm).toHaveCount(0);
  await submit(page, button(edit, "Salva modifiche"), "DELETE", logo);
  await expect(edit).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("Logo removed", { exact: true })).toBeVisible();
  assert.equal((await other.get(logo)).status(), 404);
  assert.equal((await read(other, path)).revision, after.revision + 1);
}
