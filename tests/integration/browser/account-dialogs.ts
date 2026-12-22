import assert from "node:assert/strict";
import { expect, type Page } from "@playwright/test";
import { button, dialog, read } from "./resource-actions";

export async function rowActions(page: Page) {
  await page.goto("/users");
  const row = page.getByRole("row").filter({ hasText: "mia@example.test" });
  const roles = button(row, "Ruoli");
  await expect(roles).toBeEnabled();
  await roles.press("Enter");
  const modal = dialog(page, "Ruoli di Mia");
  await expect(modal).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);
  await expect(roles).toBeFocused();
  function actions(target: Page) {
    const studio = target.getByRole("row").filter({ hasText: "Studio 01" });
    return {
      count: studio.getByRole("button", { name: /^Progetti · Studio 01/ }),
      favorite: button(studio, "Aggiungi Studio 01 ai preferiti"),
    };
  }
  const ssr = await page
    .context()
    .browser()!
    .newPage({
      javaScriptEnabled: false,
      storageState: await page.context().storageState(),
      viewport: page.viewportSize(),
    });
  try {
    await ssr.goto(new URL("/clients", page.url()).href);
    await expect(actions(ssr).count).toBeDisabled();
    await expect(actions(ssr).favorite).toBeDisabled();
  } finally {
    await ssr.close();
  }
  await page.goto("/clients");
  const { count, favorite } = actions(page);
  await expect(count).toBeEnabled();
  await expect(favorite).toBeEnabled();
  await count.press("Space");
  const projects = dialog(page, "Progetti");
  await expect(projects).toBeVisible();
  const search = projects.getByLabel("Cerca progetti");
  await search.fill("Design 21");
  await search.press("Enter");
  const links = projects.getByRole("link");
  await expect(links).toHaveText(["Design 21"]);
  await links.press("Enter");
  await expect(page).toHaveURL(/\/projects\/[^/?]+\?from=client$/);
}
async function fromMenu(page: Page, kind: string) {
  const trigger = button(page, "Azioni del " + kind);
  await trigger.press("ArrowDown");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("End");
  const item = page.getByRole("menuitem", {
    name: "Sposta nel cestino",
    exact: true,
  });
  await expect(item).toBeFocused();
  await page.keyboard.press("Enter");
  const modal = dialog(page, "Sposta nel cestino");
  await expect(modal).toBeVisible();
  return { trigger, modal };
}
export async function focusReturn(
  page: Page,
  kind: "cliente" | "progetto",
  id: string,
) {
  const client = kind === "cliente";
  await page.goto((client ? "/clients/" : "/projects/") + id);
  const primary = button(page, "Modifica dati");
  await primary.press("Enter");
  const edit = dialog(page, "Modifica " + kind);
  await expect(edit).toBeVisible();
  await button(edit, "Annulla").press("Space");
  await expect(edit).toHaveCount(0);
  await expect(primary).toBeFocused();
  const { trigger, modal } = await fromMenu(page, kind);
  const field = modal.getByLabel("Per confermare, inserisci:");
  await field.fill("ELIMINA");
  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await fromMenu(page, kind);
  await expect(field).toHaveValue("");
  await button(modal, "Annulla").press("Enter");
  await expect(modal).toHaveCount(0);
  await expect(trigger).toBeFocused();
}
export async function busyConfirm(page: Page, id: string) {
  const path = "/clients/" + id;
  const endpoint = "/api" + path + "/delete";
  await page.goto(path);
  await page.bringToFront();
  const { modal } = await fromMenu(page, "cliente");
  const field = modal.getByLabel("Per confermare, inserisci:");
  const confirm = button(modal, "Sposta nel cestino");
  await field.fill("elimina");
  await expect(confirm).toBeDisabled();
  await button(modal, "Copia").press("Enter");
  await expect(button(modal, "Copiato")).toBeVisible();
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    "ELIMINA",
  );
  await field.fill("");
  await field.press("Control+v");
  await expect(confirm).toBeEnabled();
  // Hold the single outgoing request while testing keyboard and pointer dismissal.
  const gate = Promise.withResolvers<void>();
  let calls = 0;
  await page.route("**" + endpoint, async (route) => {
    calls++;
    await gate.promise;
    await route.continue();
  });
  const result = page
    .waitForResponse((r) => new URL(r.url()).pathname === endpoint)
    .catch(() => null);
  try {
    await confirm.press("Enter");
    await expect(button(modal, "Annulla")).toBeDisabled();
    await expect(confirm).toBeDisabled();
    await expect(modal.locator('[data-slot="close"]')).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.mouse.click(5, 5);
    await expect(modal).toBeVisible();
    assert.equal((await read(page.request, "/api" + path)).deletedAt, null);
  } finally {
    gate.resolve();
  }
  assert.equal((await result)?.status(), 200);
  await expect(modal).toHaveCount(0);
  await expect(page).toHaveURL("/clients");
  await page.reload();
  assert.ok((await read(page.request, "/api" + path)).deletedAt);
  assert.equal(calls, 1);
}
