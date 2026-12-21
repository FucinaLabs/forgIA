import assert from "node:assert/strict";
import {
  chromium,
  expect,
  type APIRequestContext,
  type APIResponse,
} from "@playwright/test";
import type pg from "pg";
import { decryptValue, encryptValue } from "../../../server/lib/encryption";
import type { SavedInterview } from "../../../shared/schemas/saved-interviews";
import { createBrowserDiagnostics } from "../../support/browser-diagnostics";
import { setColorMode } from "../../support/color-mode";

export async function verifyJira(
  db: pg.Pool,
  admin: APIRequestContext,
  member: APIRequestContext,
  anonymous: APIRequestContext,
  stale: APIRequestContext,
) {
  const json = async (response: APIResponse, status = 200) => {
    assert.equal(response.status(), status, await response.text());
    return response.json();
  };
  await db.query("DELETE FROM public.forgia_rate_limit");
  const systems = "/api/ticketing/systems";
  const input = {
    name: "Jira Cloud fixture",
    provider: "jira",
    url: "https://forgia-fixture.atlassian.net",
  };
  for (const [actor, status] of [
    [anonymous, 401],
    [stale, 403],
    [member, 403],
  ] as const)
    assert.equal((await actor.post(systems, { data: input })).status(), status);
  assert.equal(
    (
      await admin.post(systems, {
        data: {
          ...input,
          url: "https://forgia-fixture.atlassian.net.evil.test",
        },
      })
    ).status(),
    400,
  );
  const browser = await chromium.launch({ headless: true });
  const diagnostics = createBrowserDiagnostics(process.env.FORGIA_TEST_URL!);
  const context = await browser.newContext({
    storageState: await admin.storageState(),
    viewport: { width: 1440, height: 1000 },
  });
  await diagnostics.attach(context);
  let systemId = "";
  try {
    const page = await context.newPage();
    await page.goto(`${process.env.FORGIA_TEST_URL}/integrations`);
    await page
      .getByRole("button", { name: "Aggiungi integrazione", exact: true })
      .click();
    await page
      .getByRole("menuitem", { name: "Jira Cloud", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Collega Jira Cloud",
      exact: true,
    });
    await expect(dialog).toBeVisible();
    const guide = dialog.getByText("Guida al collegamento Jira", {
      exact: true,
    });
    await guide.focus();
    await guide.press("Enter");
    const guideDialog = page.getByRole("dialog", {
      name: "Guida al collegamento Jira",
      exact: true,
    });
    await expect(guideDialog.getByRole("tab").first()).toHaveText(
      "Configura ForgIA",
    );
    await expect(
      guideDialog.getByRole("tab", { name: "Configura ForgIA", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await guideDialog
      .getByRole("tab", { name: "Collega il tuo account", exact: true })
      .click();
    await expect(
      guideDialog.getByRole("heading", {
        name: "Autorizza su Atlassian",
        exact: true,
      }),
    ).toBeVisible();
    await guideDialog.screenshot({
      path: ".data/test-artifacts/jira-guide-account-desktop.png",
      animations: "disabled",
    });
    await guideDialog
      .getByRole("tab", { name: "Configura ForgIA", exact: true })
      .click();
    for (const name of [
      "2. Crea l’app ForgIA — amministratore dell’installazione",
      "3. Registra la callback",
      "4. Aggiungi Jira API e i permessi",
      "5. Configura le credenziali sul server",
    ])
      await guideDialog.getByRole("button", { name, exact: true }).click();
    await expect(
      guideDialog
        .locator("code")
        .filter({ hasText: "/api/ticketing/jira/callback" }),
    ).toHaveText(`${process.env.FORGIA_TEST_URL}/api/ticketing/jira/callback`);
    await expect(
      guideDialog.locator("code").filter({ hasText: "read:jira-work" }),
    ).toHaveText("read:jira-work\nwrite:jira-work\nread:jira-user");
    await expect(
      guideDialog.getByRole("link", {
        name: "Apri la console sviluppatori",
        exact: true,
      }),
    ).toHaveAttribute(
      "href",
      "https://developer.atlassian.com/console/myapps/",
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await setColorMode(page, "dark");
    await guideDialog
      .locator("code")
      .filter({ hasText: "FORGIA_JIRA_CLIENT_ID" })
      .scrollIntoViewIfNeeded();
    await expect(
      guideDialog.locator("code").filter({ hasText: "FORGIA_JIRA_CLIENT_ID" }),
    ).toHaveText(
      "FORGIA_JIRA_CLIENT_ID=CLIENT_ID\nFORGIA_JIRA_CLIENT_SECRET=SECRET",
    );
    assert.ok(
      await guideDialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
    );
    await page.screenshot({
      path: ".data/test-artifacts/jira-guide-mobile-dark.png",
    });
    await guideDialog
      .getByRole("tab", { name: "Collega il tuo account", exact: true })
      .click();
    await guideDialog.screenshot({
      path: ".data/test-artifacts/jira-guide-account-mobile.png",
      animations: "disabled",
    });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await setColorMode(page, "light");
    await guideDialog
      .getByRole("tab", { name: "Configura ForgIA", exact: true })
      .click();
    await guideDialog.screenshot({
      path: ".data/test-artifacts/jira-guide-desktop.png",
      animations: "disabled",
    });
    await guideDialog.press("Escape");
    await expect(guideDialog).toBeHidden();
    await dialog.getByLabel("Nome", { exact: true }).fill(input.name);
    await dialog.getByLabel("URL Jira Cloud", { exact: true }).fill(input.url);
    const created = page.waitForResponse(
      (r) => r.url().endsWith(systems) && r.request().method() === "POST",
    );
    const loginStarted = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" &&
        r.request().postDataJSON()?.action === "jira-login",
    );
    await dialog.getByRole("button", { name: "Collega", exact: true }).click();
    systemId = (await (await created).json()).id;
    const login = await (await loginStarted).json();
    const auth = new URL(login.url);
    assert.equal(auth.origin, "https://auth.atlassian.com");
    const loginDialog = page.getByRole("dialog", {
      name: "Collega account Jira",
      exact: true,
    });
    await expect(
      loginDialog.getByRole("link", { name: "Apri Atlassian", exact: true }),
    ).toHaveAttribute("href", login.url);
    await expect(
      loginDialog.getByText("Guida al collegamento Jira", { exact: true }),
    ).toBeVisible();
    const callback = `/api/ticketing/jira/callback?state=${auth.searchParams.get("state")}&code=jira-admin`;
    await json(await member.get(callback, { maxRedirects: 0 }), 409);
    assert.equal(
      (
        await page.request.get(`${process.env.FORGIA_TEST_URL}${callback}`, {
          maxRedirects: 0,
        })
      ).status(),
      303,
    );
    await expect(loginDialog).toBeHidden({ timeout: 15000 });
    const row = page.getByRole("row").filter({ hasText: input.name });
    await expect(row.getByText("Collegata", { exact: true })).toBeVisible();
    await page.screenshot({
      path: ".data/test-artifacts/jira-desktop.png",
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await setColorMode(page, "dark");
    await expect(row).toBeVisible();
    await page.screenshot({
      path: ".data/test-artifacts/jira-mobile-dark.png",
      fullPage: true,
    });
    assert.equal(
      (
        await page.request.get(`${process.env.FORGIA_TEST_URL}${callback}`, {
          maxRedirects: 0,
        })
      ).status(),
      409,
      "OAuth state cannot be replayed",
    );
    await diagnostics.assertClean();
  } finally {
    await context.close();
    await browser.close();
  }
  const system = `${systems}/${systemId}`;
  assert.equal(
    (
      await admin.post(system, { data: { action: "credential", key: "token" } })
    ).status(),
    400,
  );
  const identity = await json(await admin.get("/api/identity"));
  const actor = identity.user.id;
  const stored = (
    await db.query(
      "SELECT key_encrypted FROM forgia_ticketing_credential WHERE system_id=$1 AND person_id=$2",
      [systemId, actor],
    )
  ).rows[0].key_encrypted as Buffer;
  assert.ok(!stored.includes(Buffer.from("jira-access-admin")));
  const credential = JSON.parse(
    decryptValue(stored, "ticketing-key", `${systemId}:${actor}`),
  );
  credential.expiresAt = Date.now() - 1;
  await db.query(
    "UPDATE forgia_ticketing_credential SET key_encrypted=$3 WHERE system_id=$1 AND person_id=$2",
    [
      systemId,
      actor,
      encryptValue(
        JSON.stringify(credential),
        "ticketing-key",
        `${systemId}:${actor}`,
      ),
    ],
  );
  const findProjects = { action: "projects", q: "Jira", page: 1 };
  const [projects, concurrentProjects] = await Promise.all([
    admin
      .post(system, { data: findProjects })
      .then((response) => json(response)),
    admin
      .post(system, { data: findProjects })
      .then((response) => json(response)),
  ]);
  assert.equal(projects.items[0].id, "10000");
  assert.equal(concurrentProjects.items[0].id, "10000");
  const rotated = (
    await db.query(
      "SELECT key_encrypted FROM forgia_ticketing_credential WHERE system_id=$1 AND person_id=$2",
      [systemId, actor],
    )
  ).rows[0].key_encrypted;
  assert.equal(
    JSON.parse(decryptValue(rotated, "ticketing-key", `${systemId}:${actor}`))
      .refresh,
    "jira-refresh-admin-rotated",
  );
  const metadata = await json(
    await admin.post(system, {
      data: { action: "issue-types", externalProject: "10000" },
    }),
  );
  assert.equal(metadata.items[0].id, "10001");
  const client = await json(
    await admin.post("/api/clients", {
      data: { name: "Jira client", description: "" },
    }),
    201,
  );
  const project = await json(
    await admin.post("/api/projects", {
      data: { clientId: client.id, name: "Jira project", description: "" },
    }),
    201,
  );
  const root = `/api/projects/${project.id}`;
  const association = {
    systemId,
    externalProject: "10000",
    issueTypeId: "10001",
  };
  await json(
    await admin.post(`${root}/ticketing`, {
      data: { ...association, issueTypeId: "999" },
    }),
    400,
  );
  const projectBrowser = await chromium.launch({ headless: true });
  const projectDiagnostics = createBrowserDiagnostics(
    process.env.FORGIA_TEST_URL!,
  );
  const projectContext = await projectBrowser.newContext({
    storageState: await admin.storageState(),
  });
  await projectDiagnostics.attach(projectContext);
  let connection: { id: string };
  try {
    const page = await projectContext.newPage();
    await page.goto(
      `${process.env.FORGIA_TEST_URL}/projects/${project.id}#ticket`,
    );
    await page
      .getByRole("button", {
        name: "Associa progetto al ticketing",
        exact: true,
      })
      .click();
    await page
      .getByRole("menuitem", { name: "Jira Cloud", exact: true })
      .click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Sistema di ticketing", { exact: true }).click();
    await page.getByRole("option", { name: input.name, exact: true }).click();
    await dialog
      .getByRole("button", { name: "Progetto Jira", exact: true })
      .click();
    await page
      .getByRole("option", { name: "Jira fixture (FIX)", exact: true })
      .click();
    await dialog
      .getByRole("button", { name: "Tipo di issue Jira", exact: true })
      .click();
    await page.getByRole("option", { name: "Task", exact: true }).click();
    const result = page.waitForResponse(
      (r) =>
        r.url().endsWith(`${root}/ticketing`) &&
        r.request().method() === "POST",
    );
    await dialog.getByRole("button", { name: "Collega", exact: true }).click();
    const response = await result;
    assert.equal(response.status(), 200, await response.text());
    connection = await response.json();
    await expect(dialog).toBeHidden();
    await expect(
      page.getByText("Jira fixture 1", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Totale: 23", { exact: true })).toBeVisible();
    await page.screenshot({
      path: ".data/test-artifacts/jira-ticket-count.png",
      fullPage: true,
    });
    await projectDiagnostics.assertClean();
  } finally {
    await projectContext.close();
    await projectBrowser.close();
  }
  const tickets = `${root}/ticketing/${connection.id}`;
  const search = {
    action: "search",
    q: "",
    page: 1,
    pageSize: 20,
    statusId: "",
  };
  const first = await json(await admin.post(tickets, { data: search }));
  assert.equal(first.items.length, 20);
  assert.equal(first.total, 23);
  assert.equal(first.hasMore, true);
  const last = await json(
    await admin.post(tickets, { data: { ...search, page: 2 } }),
  );
  assert.equal(last.items.length, 3);
  assert.equal(last.total, 23);
  assert.equal(last.hasMore, false);
  await json(
    await admin.post(tickets, { data: { ...search, q: "scopebad" } }),
    502,
  );
  assert.equal((await member.post(tickets, { data: search })).status(), 404);
  const isolated = await json(
    await admin.post("/api/companies", { data: { name: "Jira isolated" } }),
    201,
  );
  assert.equal(
    (
      await admin.post(system, {
        headers: { "x-forgia-company": isolated.id },
        data: findProjects,
      })
    ).status(),
    404,
  );
  assert.equal((await admin.get(`${root}/ticketing`)).status(), 200);
  const cancelled = await json(
    await admin.post(system, { data: { action: "jira-login" } }),
  );
  await json(
    await admin.post(system, {
      data: { action: "jira-cancel", id: cancelled.id },
    }),
  );
  assert.equal(
    (
      await admin.get(
        `/api/ticketing/jira/callback?state=${new URL(cancelled.url).searchParams.get("state")}&code=jira-admin`,
        { maxRedirects: 0 },
      )
    ).status(),
    409,
  );
  const wrong = await json(
    await admin.post(system, { data: { action: "jira-login" } }),
  );
  assert.equal(
    (
      await admin.get(
        `/api/ticketing/jira/callback?state=${new URL(wrong.url).searchParams.get("state")}&code=jira-wrong-site`,
        { maxRedirects: 0 },
      )
    ).status(),
    303,
  );
  assert.equal(
    (
      await json(
        await admin.post(system, {
          data: { action: "jira-status", id: wrong.id },
        }),
      )
    ).state,
    "failed",
  );
  assert.equal(
    (await json(await admin.get(systems))).items.find(
      (s: { id: string }) => s.id === systemId,
    ).hasCredential,
    true,
    "Failed reconnect preserves the existing credential",
  );
  await db.query("DELETE FROM public.forgia_rate_limit");
  await json(
    await admin.post(`${root}/repositories`, {
      data: {
        name: "Jira code",
        url: "https://git-fixture:9443/jira-interview.git",
        visibility: "public",
        username: "",
        token: "",
        credentialMode: "temporary",
        referenceBranch: "main",
      },
    }),
  );
  const base = `${root}/interviews`;
  async function publish(ticketId?: string) {
    let row: SavedInterview = await json(
      await admin.post(base, {
        data: {
          connectionId: connection.id,
          topic: "__clear__ Jira fixture",
          ...(ticketId ? { ticketId } : {}),
        },
      }),
    );
    const command = async (data: Record<string, unknown>) => {
      row = await json(
        await admin.post(`${base}/${row.id}`, {
          data: { revision: row.revision, ...data },
        }),
      );
    };
    await command({ action: "check" });
    await command({ action: "turn", answer: "", acceptAvailableCopy: true });
    if (row.state === "question") {
      await command({ action: "check" });
      await command({
        action: "turn",
        answer: "Required behavior",
        acceptAvailableCopy: true,
      });
    }
    assert.equal(row.state, "proposal");
    await command({ action: "publish", confirmed: true });
    assert.equal(row.state, "published");
    assert.match(
      row.publishedTicket!.url,
      /forgia-fixture\.atlassian\.net\/browse\//,
    );
    return row;
  }
  const created = await publish();
  assert.equal((await admin.get(`${base}/${created.id}`)).status(), 404);
  const updated = await publish("50001");
  assert.equal(updated.publishedTicket?.id, "50001");
  await json(
    await admin.post(system, { data: { action: "remove-credential" } }),
  );
  assert.equal(
    (await admin.post(system, { data: findProjects })).status(),
    409,
  );
  assert.ok(
    !(await (await admin.get(systems)).text()).includes("jira-refresh-admin"),
  );
}
