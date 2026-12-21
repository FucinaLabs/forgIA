import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import {
  expect,
  type APIRequestContext,
  type Page,
  type Locator,
} from "@playwright/test";
import { button, dialog, read, post, submit } from "./resource-actions";
import type { TicketingSystem } from "../../../shared/schemas/ticketing";

const systems = "/api/ticketing/systems";
const providers = [
  [
    "github",
    "fixture/github-repo",
    "GitHub issue",
    "/fixture/github-repo",
    "/fixture/github-repo/issues/",
    "Closed",
  ],
  [
    "gitlab",
    "71",
    "GitLab issue",
    "/fixture/gitlab",
    "/fixture/gitlab/-/issues/",
    "Closed",
  ],
  ["redmine", "7", "Fixture ticket", "/projects/7", "/issues/", "In progress"],
  ["jira", "10000", "Jira fixture", "/browse/FIX", "/browse/FIX-", "Open"],
] as const;
const systemList = async (
  api: APIRequestContext,
): Promise<TicketingSystem[]> => {
  const { items } = await read(api, systems);
  assert.doesNotMatch(
    JSON.stringify(items),
    /fixture-\w+-(admin|member)|jira-(access|refresh)/,
  );
  return items;
};
async function external(link: Locator, url: string) {
  await expect(link).toHaveAttribute("href", url);
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", /noopener/);
  await expect(link).toHaveAttribute("rel", /noreferrer/);
}
async function openExternal(page: Page, link: Locator, url: string) {
  await external(link, url);
  const [popup] = await Promise.all([page.waitForEvent("popup"), link.click()]);
  try {
    await popup.waitForLoadState();
    assert.equal(popup.url(), url);
    assert.ok(
      await popup.evaluate(() => window.opener === null && !document.referrer),
    );
    await expect(popup.locator("body")).toHaveText(
      "Isolated ticket destination",
    );
  } finally {
    await popup.close();
  }
}
async function beginJira(actor: APIRequestContext, path: string) {
  const { url } = await post(actor, path, { action: "jira-login" });
  const state = new URL(url).searchParams.get("state");
  assert.ok(state);
  return "/api/ticketing/jira/callback?state=" + state + "&code=jira-admin";
}
export async function verifyTickets(
  t: TestContext,
  page: Page,
  other: APIRequestContext,
  member: APIRequestContext,
  id: string,
) {
  const api = page.request;
  const root = "/api/projects/" + id + "/ticketing";
  const fixtures = [];
  for (const [
    provider,
    externalProject,
    title,
    projectPath,
    ticketPath,
    status,
  ] of providers) {
    const jira = provider === "jira";
    const name = "Tracker " + provider;
    const url = jira
      ? "https://forgia-fixture.atlassian.net"
      : "https://git-fixture:9443/" + provider + "/qa";
    const system = await post(api, systems, { name, provider, url });
    const path = systems + "/" + system.id;
    if (jira) {
      const callback = await api.get(await beginJira(api, path), {
        maxRedirects: 0,
      });
      assert.equal(callback.status(), 303);
    } else {
      await post(api, path, {
        action: "credential",
        key: "fixture-" + provider + "-admin",
      });
      await post(
        member,
        path,
        { action: "credential", key: "fixture-" + provider + "-member" },
        404,
      );
    }
    const connection = await post(api, root, {
      systemId: system.id,
      externalProject,
      ...(jira ? { issueTypeId: "10001" } : {}),
    });
    if (!jira)
      await post(member, path, {
        action: "credential",
        key: "fixture-" + provider + "-member",
      });
    fixtures.push({
      name,
      provider,
      jira,
      url,
      projectPath,
      ticketPath,
      title,
      status,
      path,
      connectionId: connection.id as string,
      connection: root + "/" + connection.id,
      systemId: system.id,
    });
  }
  // Intercept the first navigation of new tabs at context level, before DNS.
  await page.context().route(
    (url) => url.protocol === "https:",
    (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<body>Isolated ticket destination</body>",
      }),
  );
  await page.goto("/projects/" + id + "?keep=1#ticket");
  for (const {
    name,
    url,
    projectPath,
    ticketPath,
    title,
    status,
    connectionId,
    jira,
  } of fixtures) {
    await t.test(
      name +
        " assigned tickets, pagination, filtering and external destinations",
      async () => {
        await page.getByRole("tab", { name: new RegExp("^" + name) }).click();
        const panel = page.getByRole("region", {
          name: "Ticket di " + name,
          exact: true,
        });
        const table = panel.getByRole("table", {
          name: "Ticket assegnati a me",
        });
        const links = async (start: number, count: number) => {
          await expect(
            table.getByText(title + " " + start, { exact: true }),
          ).toBeVisible();
          const rows = table.locator("tbody tr");
          await expect(rows).toHaveCount(count);
          for (let index = 0; index < count; index++) {
            const row = rows.nth(index);
            await expect(
              row.getByText(title + " " + (start + index), { exact: true }),
            ).toBeVisible();
            await external(
              row.getByRole("link"),
              url + ticketPath + (start + index),
            );
          }
        };
        await links(1, 20);
        await button(panel, "Azioni ticketing").click();
        await openExternal(
          page,
          page.getByRole("menuitem", { name: "Apri progetto esterno" }),
          url + projectPath,
        );

        const next = panel.getByLabel(/^(Pagina seguente|Next page)$/);
        await next.click();
        await links(21, 3);
        await expect(next).toBeDisabled();
        const search = panel.getByPlaceholder("Cerca nei titoli dei ticket");
        await search.fill(title + " 23");
        await links(23, 1);
        await openExternal(
          page,
          table.getByRole("link"),
          url + ticketPath + "23",
        );
        const filterStatus = async (name: string) => {
          await button(panel, "Stato del ticket").click();
          await page.getByRole("option", { name, exact: true }).click();
        };
        await filterStatus(status);
        await expect(page).toHaveURL(
          (u) =>
            u.searchParams.get("q") === title + " 23" &&
            !!u.searchParams.get("status") &&
            !u.searchParams.has("page"),
        );
        assert.equal(
          new URL(page.url()).searchParams.get("ticketing"),
          connectionId === fixtures[0]!.connectionId ? null : connectionId,
          "The URL must refer to the displayed system",
        );
        assert.equal(new URL(page.url()).searchParams.get("keep"), "1");
        if (jira) {
          await page.reload();
          await expect(search).toHaveValue(title + " 23");
          await expect(button(panel, "Stato del ticket")).toContainText("Open");
          await links(23, 1);
        }
        await search.fill("");
        await links(jira ? 1 : 21, jira ? 20 : 3);
        if (jira) {
          await filterStatus("Closed");
          await expect(table.getByRole("link")).toHaveCount(0);
          await filterStatus("Tutti gli stati");
          await links(1, 20);
        }
      },
    );
  }
  await page.goto("/integrations");
  for (const { name, path, systemId, connection, jira } of fixtures) {
    await t.test(
      name +
        " personal revocation, project constraint and permanent system removal",
      async () => {
        const row = page.getByRole("row").filter({ hasText: name });
        const remove = jira
          ? "Scollega account Jira"
          : "Rimuovi chiave personale";
        const unlink = button(row, remove);
        const destroy = button(row, "Rimuovi sistema");
        await expect(destroy).toBeDisabled();
        await post(member, path, { action: "delete" }, 403);
        await post(other, path, { action: "delete" }, 409);
        const confirmation = async (
          title: string,
          token: string,
          cancel = false,
        ) => {
          const modal = dialog(page, title);
          const confirm = button(modal, "Rimuovi");
          const input = modal.getByPlaceholder("Digita " + token);
          await input.fill("wrong");
          await expect(confirm).toBeDisabled();
          await input.fill(token);
          if (cancel) await button(modal, "Annulla").click();
          else await submit(page, confirm, "POST", path);
          await expect(modal).toBeHidden();
        };
        const find = async (actor: APIRequestContext) =>
          (await systemList(actor)).find((item) => item.id === systemId);
        await unlink.click();
        await confirmation(remove, "RIMUOVI", true);
        assert.equal((await find(other))?.hasCredential, true);
        const pending = jira ? await beginJira(other, path) : null;
        await unlink.click();
        await confirmation(remove, "RIMUOVI");
        if (pending) {
          // A login begun in another tab cannot restore the removed account.
          const stale = await other.get(pending, { maxRedirects: 0 });
          assert.equal((await find(other))?.hasCredential, false);
          assert.equal(stale.status(), 409);
        }
        await page.reload();
        await expect(unlink).toBeDisabled();
        assert.equal((await find(other))?.hasCredential, false);
        const search = { action: "search", q: "", page: 1, pageSize: 20 };
        await post(other, connection, search, 409);
        if (!jira) {
          assert.equal((await find(member))?.hasCredential, true);
          assert.equal(
            (await post(member, connection, search)).items.length,
            20,
          );
        }
        await post(other, connection, { action: "disconnect" });
        await page.reload();
        await destroy.click();
        await confirmation("Rimuovi sistema", "ELIMINA", true);
        assert.ok(await find(other));
        await destroy.click();
        await confirmation("Rimuovi sistema", "ELIMINA");
        await page.reload();
        await expect(button(page, "Aggiungi integrazione")).toBeEnabled();
        await expect(row).toHaveCount(0);
        assert.equal(await find(other), undefined);
        assert.equal(await find(member), undefined);
      },
    );
  }
}
