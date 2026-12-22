import assert from "node:assert/strict";
import { expect, type Page, type APIRequestContext } from "@playwright/test";
import { button, post, read } from "./resource-actions";

type Entry = { id: string; name: string };
export type Catalog = { clients: Entry[]; projects: Entry[] };
export async function catalog(api: APIRequestContext): Promise<Catalog> {
  const clients: Entry[] = [],
    projects: Entry[] = [];
  const create = async (
    name: string,
    clientId?: string,
    action?: "archive" | "delete",
  ) => {
    const url = clientId ? "/api/projects" : "/api/clients";
    const { id } = await post(
      api,
      url,
      { name, clientId, description: "" },
      201,
    );
    const target = url + "/" + id;
    if (action)
      await post(api, target + "/" + action, {
        revision: (await read(api, target)).revision,
      });
    return { id, name };
  };
  for (let i = 1; i <= 21; i++) {
    const n = String(i).padStart(2, "0");
    clients.push(await create("Studio " + n));
    projects.push(await create("Design " + n, clients[0]!.id));
  }
  projects.push(await create("Outside", clients[1]!.id));
  await create("Former studio", undefined, "delete");
  await create("Old design", clients[0]!.id, "archive");
  await create("Discarded design", clients[0]!.id, "delete");
  return { clients, projects };
}
const panel = (page: Page, title: string) =>
  page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: title, exact: true }) })
    .last();
export async function dashboard(page: Page, member: Page, data: Catalog) {
  await page.goto("/");
  for (const kind of ["clients", "projects"] as const) {
    const card = panel(
      page,
      kind === "clients" ? "Clienti" : "Progetti attivi",
    );
    const list = await read(page.request, "/api/" + kind + "?state=active");
    const entries = data[kind];
    assert.equal(list.total, entries.length);
    await expect(
      card.getByText(String(entries.length), { exact: true }),
    ).toBeVisible();
    const links = card.getByRole("listitem").getByRole("link");
    await expect(links).toHaveText(
      entries.slice(0, 6).map((item) => item.name),
    );
    await expect(
      card.getByRole("link", { name: "Apri elenco" }),
    ).toHaveAttribute("href", "/" + kind);
    await links.first().press("Enter");
    await expect(page).toHaveURL(
      (url) => url.pathname === "/" + kind + "/" + entries[0]!.id,
    );
    await page.goBack();
  }
  await member.goto("/");
  await expect(
    member.getByRole("heading", { name: "Dashboard" }),
  ).toBeVisible();
  for (const kind of ["clients", "projects"] as const) {
    assert.equal((await member.request.get("/api/" + kind)).status(), 403);
    await expect(
      member.getByRole("heading", {
        name: kind === "clients" ? "Clienti" : "Progetti attivi",
        exact: true,
      }),
    ).toHaveCount(0);
  }
  const project = "/api/projects/" + data.projects[0]!.id;
  const personId = (await read(member.request, "/api/identity")).user.id;
  await post(page.request, project + "/people/add", {
    personId,
    revision: (await read(page.request, project)).revision,
  });
  await member.reload();
  for (const kind of ["clients", "projects"] as const) {
    const card = panel(
      member,
      kind === "clients" ? "Clienti" : "Progetti attivi",
    );
    const visible = await read(member.request, "/api/" + kind);
    assert.equal(visible.total, 1);
    await expect(card.getByText("1", { exact: true })).toBeVisible();
    await expect(card.getByRole("listitem").getByRole("link")).toHaveText([
      data[kind][0]!.name,
    ]);
  }
}
export async function favorites(page: Page, member: Page, data: Catalog) {
  const favorites = panel(page, "Preferiti");
  const entries = [
    ["clients", data.clients[8]!],
    ["projects", data.projects[9]!],
  ] as const;
  for (const [kind, item] of entries) {
    await page.goto("/" + kind + "/" + item.id);
    const add = button(page, "Aggiungi " + item.name + " ai preferiti");
    await expect(add).toBeEnabled();
    await add.press("Space");
    await expect(
      button(page, "Rimuovi " + item.name + " dai preferiti"),
    ).toHaveAttribute("aria-pressed", "true");
  }
  await page.goto("/");
  await page.reload();
  await expect(favorites.getByRole("link")).toHaveCount(2);
  await expect(
    favorites.getByText(data.clients[0]!.name, { exact: true }),
  ).toBeVisible();
  await member.goto("/");
  await expect(
    panel(member, "Preferiti").getByText(/Nessun preferito salvato/),
  ).toBeVisible();
  for (const [kind, item] of entries) {
    const link = favorites.getByRole("link", { name: item.name, exact: true });
    await link.press("Enter");
    await expect(page).toHaveURL(
      (url) => url.pathname === "/" + kind + "/" + item.id,
    );
    await page.goBack();
    const remove = button(favorites, "Rimuovi " + item.name + " dai preferiti");
    await expect(remove).toBeEnabled();
    await remove.press("Enter");
    await expect(link).toHaveCount(0);
    await page.reload();
    await expect(link).toHaveCount(0);
  }
  await expect(favorites.getByText(/Nessun preferito salvato/)).toBeVisible();
  assert.deepEqual((await read(page.request, "/api/favorites")).items, []);
}
export async function retryPanels(page: Page) {
  await page.goto("/profile");
  const names = ["clients", "projects", "favorites"];
  const calls = new Map<string, number>();
  // Fail just the first browser read of each panel, before any lists are cached.
  const pattern = /\/api\/(clients|projects|favorites)(\?|$)/;
  await page.route(pattern, async (route) => {
    const path = new URL(route.request().url()).pathname.split("/").pop()!;
    const count = (calls.get(path) ?? 0) + 1;
    calls.set(path, count);
    if (count === 1)
      await route.fulfill({
        status: 408,
        json: { message: "Panel unavailable" },
      });
    else await route.continue();
  });
  try {
    await page
      .getByRole("link", { name: "ForgIA — Vai alla panoramica", exact: true })
      .press("Enter");
    const notices = page.locator(".forgia-notification-error");
    await expect(notices).toHaveCount(3);
    for (const name of names) assert.equal(calls.get(name), 1);
    for (const [i, name] of [
      "i progetti",
      "i clienti",
      "i preferiti",
    ].entries()) {
      const notice = notices.filter({
        hasText: "Impossibile caricare " + name + ".",
      });
      await button(notice, "Riprova caricamento").press("Enter");
      await expect(notices).toHaveCount(2 - i);
    }
    for (const name of names) assert.equal(calls.get(name), 2);
    await expect(panel(page, "Clienti").getByRole("listitem")).toHaveCount(6);
    await expect(
      panel(page, "Progetti attivi").getByRole("listitem"),
    ).toHaveCount(6);
    await expect(
      panel(page, "Preferiti").getByText(/Nessun preferito salvato/),
    ).toBeVisible();
  } finally {
    await page.unroute(pattern);
  }
}
