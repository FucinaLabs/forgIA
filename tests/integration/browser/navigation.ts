import assert from "node:assert/strict";
import { expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

export async function verifyCodeDownload(page: Page, email: string) {
  const codes = await page.locator(".backup-codes code").allTextContents();
  assert.equal(new Set(codes).size, 10);
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Scarica i codici" }).click(),
  ]);
  try {
    assert.equal(file.suggestedFilename(), "forgia-codici-recupero.txt");
    const text = await readFile(await file.path(), "utf8");
    // Never print file content or codes in assertion diffs.
    assert.ok(
      text ===
        "ForgIA · " +
          email +
          "\nCodici di recupero personali (ciascuno utilizzabile una sola volta)\n\n" +
          codes.join("\n") +
          "\n",
      "Downloaded codes must exactly match this account and screen",
    );
    await expect(page.getByRole("checkbox")).not.toBeChecked();
    await expect(
      page.getByRole("link", { name: "Vai alla panoramica", exact: true }),
    ).toHaveCount(0);
    assert.ok(
      await page.evaluate(
        (values) =>
          values.every(
            (value) =>
              !JSON.stringify([localStorage, sessionStorage]).includes(value),
          ),
        codes,
      ),
    );
  } finally {
    await file.delete();
  }
}

function button(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true });
}
async function openPalette(page: Page) {
  await button(page, "Ricerca rapida").click();
  return page.getByRole("dialog", { name: "Ricerca rapida" });
}

export async function verifyPaletteSwitch(
  page: Page,
  base: string,
  name: string,
) {
  const palette = await openPalette(page);
  await palette.getByRole("textbox").fill(name);
  await palette.getByRole("option").filter({ hasText: name }).click();
  await expect(page).toHaveURL(base + "/");
  await expect(
    page.locator("header").getByRole("link", { name, exact: true }),
  ).toBeVisible();
  await button(page, "Pagine recenti").click();
  await expect(page.getByRole("menuitem")).toHaveCount(1);
  await expect(page.getByRole("menuitem")).toHaveText("Dashboard");
  await page.keyboard.press("Escape");
}

async function shortcuts(page: Page, base: string) {
  await page.goto(base + "/");
  await button(page, "Comprimi sidebar").click();
  await expect(button(page, "Espandi sidebar")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await page.reload();
  await button(page, "Espandi sidebar").click();
  await expect(button(page, "Comprimi sidebar")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  const skip = page.getByRole("link", { name: "Vai al contenuto" });
  await skip.focus();
  await skip.press("Enter");
  await expect(page).toHaveURL(base + "/#main-content");
  await page.keyboard.press("Tab");
  assert.ok(
    await page.evaluate(() => !!document.activeElement?.closest("main")),
  );
  await page.goto(base + "/");
  await button(page, "Pagine recenti").click();
  await expect(page.getByRole("menuitem")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Alt+2");
  await expect(page).toHaveURL(base + "/clients");
  await expect(button(page, "Nuovo cliente")).toBeVisible();
  await page.keyboard.press("Alt+n");
  const modal = page.getByRole("dialog", { name: "Nuovo cliente" });
  await modal.getByLabel("Nome", { exact: true }).press("Alt+3");
  await expect(modal).toBeVisible();
  await expect(page).toHaveURL(base + "/clients");
  await modal.getByRole("button", { name: "Annulla" }).click();
  await expect(modal).toHaveCount(0);
  await page.keyboard.press("Alt+3");
  await expect(page).toHaveURL(base + "/projects");
  await expect(
    page.getByRole("heading", { level: 1, name: "Progetti" }),
  ).toBeVisible();
  for (const [key, path] of [
    ["ArrowLeft", "/clients"],
    ["ArrowLeft", "/"],
    ["ArrowLeft", "/"],
    ["ArrowRight", "/clients"],
  ] as const) {
    await page.keyboard.press("Alt+" + key);
    await expect(page).toHaveURL(base + path);
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: path === "/" ? "Dashboard" : "Clienti",
      }),
    ).toBeVisible();
  }
  await button(page, "Pagine recenti").click();
  await expect(page.getByRole("menuitem")).toHaveCount(3);
  await page.getByRole("menuitem", { name: "Dashboard", exact: true }).click();
  await expect(page).toHaveURL(base + "/");
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  await page.keyboard.press("Alt+ArrowRight");
  await button(page, "Pagine recenti").click();
  await expect(page).toHaveURL(base + "/");
  await expect(page.getByRole("menuitem").first()).toHaveText("Dashboard");
  await page.keyboard.press("Escape");
}

async function findResources(
  page: Page,
  member: Page,
  base: string,
  clientId: string,
  projectId: string,
) {
  const palette = page.getByRole("dialog", { name: "Ricerca rapida" });
  await page.mouse.move(1, 1);
  await page.keyboard.press("Alt+k");
  const search = palette.getByRole("textbox");
  const responses = ["clients", "projects"].map((kind) =>
    page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        url.pathname === "/api/" + kind &&
        url.searchParams.get("q") === "QA Meridian"
      );
    }),
  );
  await search.fill("QA Meridian");
  for (const response of await Promise.all(responses))
    assert.equal(response.status(), 200);
  const choices = palette.getByRole("option");
  await expect(choices).toHaveCount(2);
  await expect(choices.first()).toContainText("QA Meridian project");
  await search.fill("No Meridian match");
  await search.press("Enter");
  await expect(palette).toBeVisible();
  await expect(choices).toHaveCount(0);
  await search.fill("QA Meridian");
  await expect(choices).toHaveCount(2);
  await search.press("ArrowUp");
  await expect(choices.last()).toHaveAttribute("aria-selected", "true");
  await search.press("ArrowDown");
  await expect(choices.first()).toHaveAttribute("aria-selected", "true");
  await search.press("Enter");
  await expect(page).toHaveURL(base + "/projects/" + projectId);
  await expect(
    page.getByRole("heading", { name: "QA Meridian project" }),
  ).toBeVisible();
  await page.keyboard.press("Alt+6");
  await expect(page).toHaveURL(
    base + "/projects/" + projectId + "#participants",
  );
  await page.keyboard.press("Alt+9");
  await expect(page).toHaveURL(
    base + "/projects/" + projectId + "#participants",
  );
  await page.keyboard.press("Alt+1");
  await expect(page).toHaveURL(base + "/projects/" + projectId);
  await page.keyboard.press("Alt+0");
  await expect(page).toHaveURL(base + "/projects");
  const again = await openPalette(page);
  await again.getByRole("textbox").fill("QA Meridian");
  await again.getByText("QA Meridian client", { exact: true }).click();
  await expect(page).toHaveURL(base + "/clients/" + clientId);
  await member.goto(base + "/");
  const restricted = await openPalette(member);
  await expect(
    restricted.getByRole("option", { name: /Dashboard/ }),
  ).toBeVisible();
  await expect(
    restricted.getByText("Utenti e ruoli", { exact: true }),
  ).toHaveCount(0);
  await restricted.getByRole("textbox").fill("QA Meridian");
  await expect(restricted.getByText("Nessun risultato trovato.")).toBeVisible();
  await restricted.getByRole("textbox").press("Enter");
  await expect(restricted).toBeVisible();
  await member.keyboard.press("Escape");
}

async function editClient(page: Page, base: string, id: string) {
  const api = page.context().request;
  const url = base + "/api/clients/" + id;
  const original = await (await api.get(url)).json();
  await button(page, "Modifica dati").click();
  const dialog = page.getByRole("dialog", { name: "Modifica cliente" });
  await dialog.getByLabel("Nome", { exact: true }).fill("  Meridian renamed  ");
  await dialog
    .getByLabel("Descrizione", { exact: true })
    .fill("Prima riga\nSeconda riga");
  await dialog.getByRole("button", { name: "Salva modifiche" }).click();
  await expect(dialog).toHaveCount(0);
  const updated = await (await api.get(url)).json();
  assert.equal(updated.name, "Meridian renamed");
  assert.equal(updated.description, "Prima riga\nSeconda riga");
  assert.ok(updated.revision > original.revision);
  const stale = await api.patch(url, {
    headers: { Origin: base },
    data: { revision: original.revision, name: "Stale name", description: "" },
  });
  assert.equal(stale.status(), 409);
  await page.reload();
  await expect(page.getByRole("heading", { name: updated.name })).toBeVisible();
  await expect(
    page.getByText(updated.description, { exact: true }),
  ).toBeVisible();
  return updated.name as string;
}

export async function verifyNavigation(page: Page, member: Page, base: string) {
  const api = page.context().request;
  const headers = { Origin: base };
  const create = async (type: string, name: string, extra = {}) => {
    const response = await api.post(base + "/api/" + type, {
      headers,
      data: { name, description: "", ...extra },
    });
    assert.equal(response.status(), 201);
    return (await response.json()).id as string;
  };
  const client = await create("clients", "QA Meridian client");
  const project = await create("projects", "QA Meridian project", {
    clientId: client,
  });
  await shortcuts(page, base);
  await findResources(page, member, base, client, project);
  const name = await editClient(page, base, client);
  const favorites = base + "/api/favorites";
  for (const [type, id, label] of [
    ["client", client, name],
    ["project", project, "QA Meridian project"],
  ] as const) {
    await page.goto(base + "/" + type + "s/" + id);
    const add = button(page, "Aggiungi " + label + " ai preferiti");
    const remove = button(page, "Rimuovi " + label + " dai preferiti");
    await add.click();
    await expect(remove).toHaveAttribute("aria-pressed", "true");
    const repeat = await api.put(favorites, {
      headers,
      data: { type, id, favorite: true },
    });
    assert.equal(repeat.status(), 200);
    const html = await page.reload();
    assert.ok(
      (await html!.text()).includes(
        'aria-label="Rimuovi ' + label + ' dai preferiti"',
      ),
      "The stored favorite must be selected in the server render",
    );
    await expect(remove).toHaveAttribute("aria-pressed", "true");
    const count = async (actor: Page) => {
      const response = await actor.context().request.get(favorites);
      assert.equal(response.status(), 200);
      return (await response.json()).items.filter(
        (item: { id: string }) => item.id === id,
      ).length;
    };
    assert.equal(await count(page), 1);
    assert.equal(await count(member), 0);
    // The shared favorites request must not let late counts change tab
    // markup between the server render and hydration of the resource list.
    const list = await page.goto(base + "/" + type + "s");
    const serverTabs = await page.evaluate(
      (source) => {
        const doc = new DOMParser().parseFromString(source, "text/html");
        return [...doc.querySelectorAll('main [role="tab"]')].map(
          (tab) => tab.textContent,
        );
      },
      await list!.text(),
    );
    assert.ok(serverTabs.length >= 2);
    await expect(page.getByRole("main").getByRole("tab")).toHaveText(
      serverTabs,
    );
    await expect(remove).toHaveAttribute("aria-pressed", "true");
    await remove.click();
    await expect(add).toHaveAttribute("aria-pressed", "false");
    await page.reload();
    await expect(add).toHaveAttribute("aria-pressed", "false");
    assert.equal(await count(page), 0);
  }
  await verifyProjectChanges(
    page,
    base,
    project,
    await create("clients", "Meridian target"),
  );
}

async function verifyProjectChanges(
  page: Page,
  base: string,
  project: string,
  destination: string,
) {
  const api = page.context().request;
  const path = base + "/api/projects/" + project;
  await page.goto(base + "/projects/" + project);
  const read = async () => (await api.get(path)).json();
  async function action(name: string) {
    await button(page, "Azioni del progetto").click();
    await page.getByRole("menuitem", { name, exact: true }).click();
    return page.getByRole("dialog", { name, exact: true });
  }
  const transfer = await action("Trasferisci progetto");
  const submit = transfer.getByRole("button", {
    name: "Trasferisci progetto",
    exact: true,
  });
  await expect(submit).toBeDisabled();
  await transfer.getByLabel("Cliente", { exact: true }).click();
  await page
    .getByPlaceholder("Cerca cliente", { exact: true })
    .fill("Meridian target");
  await page
    .getByRole("option", { name: "Meridian target", exact: true })
    .click();
  await submit.click();
  await expect(transfer).toHaveCount(0);
  await page.reload();
  await expect(
    page
      .getByRole("navigation", { name: "Percorso corrente" })
      .getByRole("link", { name: "Meridian target" }),
  ).toHaveAttribute("href", "/clients/" + destination);
  assert.equal((await read()).clientId, destination);

  async function confirm(name: string, required?: string) {
    const modal = page.getByRole("dialog", { name, exact: true });
    const apply = modal.getByRole("button", { name, exact: true });
    if (required) {
      await expect(apply).toBeDisabled();
      await modal.getByLabel("Per confermare, inserisci:").fill(required);
    }
    await apply.click();
    await expect(modal).toHaveCount(0);
    await page.reload();
  }
  await action("Archivia progetto");
  await confirm("Archivia progetto", "ARCHIVIA");
  await expect(page.getByText("Archiviato", { exact: true })).toBeVisible();
  await expect(button(page, "Modifica dati")).toHaveCount(0);
  await button(page, "Riattiva progetto").click();
  await confirm("Riattiva progetto");
  await expect(button(page, "Modifica dati")).toBeVisible();
  const active = await read();
  assert.equal(active.state, "active");
  const trash = await api.post(path + "/delete", {
    headers: { Origin: base },
    data: { revision: active.revision },
  });
  assert.equal(trash.status(), 200);
  await page.reload();
  await expect(page.getByText("Nel cestino", { exact: true })).toBeVisible();
  await button(page, "Ripristina progetto").click();
  await confirm("Ripristina progetto", "RIPRISTINA");
  await expect(button(page, "Modifica dati")).toBeVisible();
  assert.equal((await read()).state, "active");
}
