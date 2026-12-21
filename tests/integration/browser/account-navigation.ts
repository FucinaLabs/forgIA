import assert from "node:assert/strict";
import { expect, type Page } from "@playwright/test";
import { button, choose } from "./resource-actions";
import type { Catalog } from "./account-dashboard";
export async function verifyPicker(
  page: Page,
  data: Catalog,
  kind: "clients" | "projects",
) {
  const clients = kind === "clients",
    entries = data[kind];
  const first = entries[0]!,
    last = entries[20]!;
  const path = "/projects/" + data.projects[0]!.id;
  await page.goto(path + "?from=client#participants");
  const trail = page.getByRole("navigation", { name: "Percorso corrente" });
  await expect(trail.getByRole("link")).toHaveText([
    "Controls",
    "Studio 01",
    "Design 01",
  ]);
  const trigger = button(trail, clients ? "Cambia cliente" : "Cambia progetto");
  await trigger.press("Enter");
  const search = page.getByLabel("Cerca per nome", { exact: true });
  await expect(search).toBeVisible();
  const popup = page.locator('[role="dialog"]').filter({ has: search });
  const results = popup.getByRole("link");
  const selectState = async (label: string) => {
    await popup.getByLabel("Stato", { exact: true }).click();
    await page.getByRole("option", { name: label, exact: true }).click();
  };
  await expect(results).toHaveText(
    entries.slice(0, 20).map((item) => item.name),
  );
  const prev = button(popup, "Pagina precedente"),
    next = button(popup, "Pagina successiva");
  await expect(prev).toBeDisabled();
  await next.press("Enter");
  await expect(results).toHaveText([last.name]);
  await expect(next).toBeDisabled();
  await prev.press("Space");
  await expect(results.first()).toHaveText(first.name);
  await next.click();
  await expect(results).toHaveText([last.name]);
  await search.fill("missing");
  await search.press("Enter");
  await expect(popup.getByText("Nessun risultato.")).toBeVisible();
  await expect(prev).toBeDisabled();
  await search.fill("");
  await search.press("Enter");
  await expect(results).toHaveCount(20);
  for (const [label, name] of clients
    ? [["Cestino", "Former studio"]]
    : [
        ["Archiviati", "Old design"],
        ["Cestino", "Discarded design"],
      ]) {
    await selectState(label!);
    await expect(results).toHaveText([name!]);
  }
  await selectState("Attivi");
  await search.fill(last.name);
  await expect(results).toHaveText([last.name]);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await trigger.press("Space");
  await expect(search).toHaveValue("");
  await next.click();
  await expect(results).toHaveText([last.name]);
  await results.first().press("Enter");
  const destination =
    "/" + kind + "/" + last.id + (clients ? "" : "?from=client");
  await expect(page).toHaveURL(
    (url) => url.pathname + url.search === destination && !url.hash,
  );
  await page.reload();
  await expect(trail.getByRole("link", { name: last.name })).toHaveAttribute(
    "href",
    destination,
  );
  if (!clients) {
    await page.getByRole("link", { name: "Torna al cliente" }).press("Enter");
    await expect(page).toHaveURL(
      (url) =>
        url.pathname + url.hash ===
        "/clients/" + data.clients[0]!.id + "#projects",
    );
    await page.goto(path);
    await expect(
      page.getByRole("link", { name: "Torna ai progetti" }),
    ).toHaveAttribute("href", "/projects");
    await trail.getByRole("link", { name: "Studio 01" }).press("Enter");
    await expect(page).toHaveURL(
      (url) => url.pathname === "/clients/" + data.clients[0]!.id,
    );
  }
}
export async function verifySearch(page: Page) {
  await page.goto("/clients?q=Studio&page=2&pageSize=10&view=cards&keep=x");
  const search = page.getByLabel("Cerca clienti", { exact: true });
  const results = page
    .getByLabel("Elenco clienti", { exact: true })
    .getByRole("link", { name: /^Studio/ });
  await expect(results).toHaveCount(10);
  await expect(results.first()).toHaveText("Studio 11");
  await page.getByLabel(/^(Pagina precedente|Previous page)$/).press("Enter");
  await expect(results.first()).toHaveText("Studio 01");
  await page.getByLabel(/^(Pagina seguente|Next page)$/).press("Enter");
  await expect(results.first()).toHaveText("Studio 11");
  await choose(page, "Righe per pagina", "20");
  await expect(results).toHaveCount(20);
  await expect(page).toHaveURL(
    (url) =>
      !url.searchParams.has("page") &&
      !url.searchParams.has("pageSize") &&
      url.searchParams.get("keep") === "x",
  );
  const queries: string[] = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (
      u.pathname === "/api/clients" &&
      u.searchParams.get("state") === "active" &&
      u.searchParams.get("pageSize") === "20"
    )
      queries.push(u.searchParams.get("q") || "");
  });
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 2000));
  try {
    await search.fill("no");
    await search.fill(" Studio 08 ");
    await page.clock.runFor(299);
    assert.equal(new URL(page.url()).searchParams.get("q"), "Studio");
    await page.clock.runFor(1);
    await expect(results).toHaveText(["Studio 08"]);
    await search.fill("Studio 20");
    await search.press("Enter");
    await expect(results).toHaveText(["Studio 20"]);
    await page.clock.runFor(500);
    assert.deepEqual(queries, ["Studio 08", "Studio 20"]);
  } finally {
    await page.clock.resume();
  }
  await page.reload();
  await expect(search).toHaveValue("Studio 20");
  await expect(results).toHaveText(["Studio 20"]);
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get("view") === "cards" &&
      url.searchParams.get("keep") === "x",
  );
}
