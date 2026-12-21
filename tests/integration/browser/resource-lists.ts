import assert from "node:assert/strict";
import { expect, type Page } from "@playwright/test";
import { button, choose, post, read } from "./resource-actions";

export async function verifyResourceList(
  page: Page,
  kind: "clients" | "projects",
  clientId: string,
) {
  const api = page.request;
  const clients = kind === "clients";
  const path = "/api/" + kind;
  const label = clients ? "clienti" : "progetti";
  const stem = clients ? "Atlas" : "Solstice";
  const make = (name: string) =>
    post(
      api,
      path,
      {
        name,
        description: "Item " + name.slice(-2),
        ...(!clients ? { clientId } : {}),
      },
      201,
    );
  const names = Array.from(
    { length: 11 },
    (_, i) => stem + " " + String(i + 1).padStart(2, "0"),
  );
  for (const name of names.toReversed()) await make(name);
  async function seedState(action: "archive" | "delete") {
    const item = await make(stem + " " + action);
    const target = path + "/" + item.id;
    await post(api, target + "/" + action, {
      revision: (await read(api, target)).revision,
    });
  }
  await seedState("delete");
  if (!clients) await seedState("archive");
  const search = stem.toUpperCase();
  const listing = await read(api, path + "?q=" + search + "&pageSize=10");
  assert.equal(listing.total, 11);
  assert.deepEqual(
    listing.items.map((row: { name: string }) => row.name),
    names.slice(0, 10),
  );
  const filtered = await read(
    api,
    path +
      "?name=" +
      stem +
      "&description=Item%2011" +
      (clients ? "" : "&clientId=" + clientId + "&clientName=orb"),
  );
  assert.deepEqual(
    filtered.items.map((r: { name: string }) => r.name),
    [names[10]],
  );
  await page.goto("/" + kind);
  const input = page.getByLabel("Cerca " + label, { exact: true });
  await input.fill(search);
  await input.press("Enter");
  const results = page
    .getByLabel("Elenco " + label, { exact: true })
    .getByRole("link", { name: new RegExp("^" + stem) });
  await expect(results).toHaveText(names);
  await choose(page, "Righe per pagina", "10");
  await expect(results).toHaveText(names.slice(0, 10));
  await page.getByLabel(/^(Pagina seguente|Next page)$/).click();
  await expect(results).toHaveText(names.slice(10));
  await button(page, "Mostra a schede").click();
  await expect(page).toHaveURL(/view=cards/);
  await page.reload();
  await expect(input).toHaveValue(search);
  await expect(results).toHaveText(names.slice(10));
  assert.equal(new URL(page.url()).searchParams.get("page"), "2");
  await button(page, "Mostra tabella").click();
  if (!clients) {
    await page.getByRole("tab", { name: /^Archiviati/ }).click();
    await expect(results).toHaveText([stem + " archive"]);
    await expect(page).toHaveURL(
      (url) =>
        url.searchParams.get("state") === "archived" &&
        !url.searchParams.has("page"),
    );
  }
  await page.getByRole("tab", { name: /^Cestino/ }).click();
  await expect(results).toHaveText([stem + " delete"]);
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get("state") === "trash" &&
      !url.searchParams.has("page"),
  );
  await page.reload();
  await expect(results).toHaveText([stem + " delete"]);
  await page.getByRole("tab", { name: /^Attivi/ }).click();
  await expect(results).toHaveText(names.slice(0, 10));
  await input.fill("no matching records");
  await input.press("Enter");
  await expect(page.getByText("Totale: 0", { exact: true })).toBeVisible();
  await input.fill(stem + " 01");
  await input.press("Enter");
  await expect(results).toHaveCount(1);
  const href = await results.getAttribute("href");
  await results.click();
  await expect(page).toHaveURL(href!);
  assert.equal(
    (await read(api, "/api" + new URL(page.url()).pathname)).name,
    names[0],
  );
}
