import { verifyKnowledge } from "./browser/resource-knowledge";
import {
  verifyKnowledgeLimits,
  verifyReadOnlyKnowledge,
  verifyOrganizationBoundary,
} from "./api/resource-knowledge";
import {
  verifyProjectEditor,
  verifyTrash,
  verifyProjectConflict,
} from "./browser/resource-lifecycle";
import {
  verifyManagers,
  verifyManagerEditor,
  verifyParticipants,
  verifyProjectAdmin,
} from "./browser/resource-roles";
import { verifyResourceList } from "./browser/resource-lists";
import assert from "node:assert/strict";
import test from "node:test";
import {
  chromium,
  request,
  expect,
  type APIRequestContext,
} from "@playwright/test";
import { createBrowserDiagnostics } from "../support/browser-diagnostics";
import { totp } from "../support/totp";
import {
  button,
  dialog,
  read,
  post,
  expectStatus,
  submit,
  headers,
} from "./browser/resource-actions";

const base = process.env.FORGIA_TEST_URL!;
const password = "Resource testing 462! instance";

async function authenticate(
  api: APIRequestContext,
  email: string,
  secret?: string,
) {
  await post(api, "/api/auth/sign-in/email", { email, password });
  const uri =
    secret ??
    (
      await post(api, "/api/auth/two-factor/enable", {
        password,
        method: "totp",
      })
    ).totpURI;
  await post(api, "/api/auth/two-factor/verify-totp", { code: totp(uri) });
  const { user } = await read(api, "/api/identity");
  assert.equal(user.email, email);
  return { id: user.id as string, uri: uri as string };
}

test(
  "Clients, projects and knowledge in an isolated installation",
  { timeout: 300000 },
  async (t) => {
    assert.equal(new URL(base).hostname, "127.0.0.1");
    assert.match(
      process.env.FORGIA_TEST_PROJECT ?? "",
      /^forgia-identity-test-[a-f0-9-]{36}$/,
    );
    const browser = await chromium.launch();
    const diagnostics = createBrowserDiagnostics(base);
    const context = await browser.newContext({
      baseURL: base,
      viewport: { width: 1480, height: 1100 },
    });
    const other = await request.newContext({ baseURL: base });
    const member = await request.newContext({ baseURL: base });
    t.after(async () => {
      await Promise.all([browser.close(), other.dispose(), member.dispose()]);
    });
    await diagnostics.attach(context);
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const api = page.request;
    const root = "owner@example.test",
      email = "inga@example.test";
    await post(
      api,
      "/api/setup",
      {
        email: root,
        password,
        name: "Owner",
        instanceName: "Resources",
        bootstrapToken: "integration-only-bootstrap-token-32-characters",
      },
      201,
    );
    const admin = await authenticate(api, root);
    await authenticate(other, root, admin.uri);
    const { link } = await post(
      api,
      "/api/admin/invitations",
      { email, delivery: "link" },
      201,
    );
    await post(
      member,
      "/api/invitations/accept",
      {
        email,
        name: "Inga",
        password,
        token: new URLSearchParams(new URL(link).hash.slice(1)).get("token"),
      },
      201,
    );
    const person = await authenticate(member, email);
    const foreign = {
      "x-forgia-organization": (
        await post(
          api,
          "/api/organizations",
          { name: "Separate workspace", description: "" },
          201,
        )
      ).id,
    };
    const client = await post(
      api,
      "/api/clients",
      { name: "Orbit", description: "First client" },
      201,
    );
    const project = await post(
      api,
      "/api/projects",
      { name: "Mercury", clientId: client.id, description: "First project" },
      201,
    );
    const path = "/api/projects/" + project.id;

    await t.test(
      "The client overview opens project creation with its own client selected",
      async () => {
        await page.goto("/clients/" + client.id);
        await button(page, "Azioni del cliente").click();
        await page.getByRole("menuitem", { name: "Nuovo progetto" }).click();
        const modal = dialog(page, "Nuovo progetto");
        await expect(modal).toBeVisible();
        await expect(
          modal.getByLabel("Cliente", { exact: true }),
        ).toContainText("Orbit");
        await modal.getByLabel("Nome", { exact: true }).fill("Orbit child");
        await submit(
          page,
          button(modal, "Crea progetto"),
          "POST",
          "/api/projects",
          201,
        );
        await page.waitForURL(/\/projects\/[^/?]+\?from=client$/);
        await page.reload();
        const created = await read(
          other,
          "/api" + new URL(page.url()).pathname,
        );
        assert.equal(created.clientId, client.id);
        assert.equal(created.name, "Orbit child");
      },
    );

    for (const [area, endpoint, url] of [
      ["organization", "/api/admin/knowledge", "/settings#knowledge"],
      ["project", path + "/knowledge", path.slice(4) + "#knowledge"],
    ] as const) {
      for (const action of ["edit", "delete"] as const) {
        await t.test(
          area +
            " knowledge refuses stale " +
            action +
            " without losing concurrent edits",
          async () => {
            const item = await post(
              api,
              endpoint,
              { title: "Race " + action, content: "Original" },
              201,
            );
            const target = endpoint + "/" + item.id;
            await page.goto("about:blank");
            await page.goto(url);
            const row = page.getByRole("row").filter({ hasText: item.title });
            const editing = action === "edit";
            await button(
              row,
              editing ? "Modifica documento" : "Elimina documento",
            ).click();
            const modal = dialog(
              page,
              editing ? "Modifica documento" : "Elimina documento knowledge",
            );
            if (editing) await modal.locator("textarea").fill("Unsaved draft");
            else
              await modal
                .getByLabel("Per confermare, inserisci:")
                .fill("ELIMINA");
            await expectStatus(
              await other.patch(target, {
                headers,
                data: { content: "Committed elsewhere" },
              }),
              200,
            );
            await submit(
              page,
              button(modal, editing ? "Salva modifiche" : "Elimina"),
              editing ? "PATCH" : "DELETE",
              target,
              409,
            );
            await expect(modal).toBeVisible();
            if (editing)
              await expect(modal.locator("textarea")).toHaveValue(
                "Unsaved draft",
              );
            const list = await read(api, endpoint);
            assert.equal(
              list.items.find((d: { id: string }) => d.id === item.id)?.content,
              "Committed elsewhere",
            );
            await expectStatus(await other.delete(target, { headers }), 200);
          },
        );
      }
    }
    for (const kind of ["clients", "projects"] as const)
      await t.test(
        kind + " filtered pages, states, order, cards and navigation",
        () => verifyResourceList(page, kind, client.id),
      );
    await t.test(
      "Client managers are scoped, concurrent assignments and stale revocations are checked",
      () =>
        verifyManagers(api, other, member, person.id, email, client.id, path),
    );
    await t.test(
      "Client assignments via the role editor change inherited project permissions",
      () =>
        verifyManagerEditor(page, member, person.id, email, client.id, path),
    );
    await t.test("Project participant lookup, add and role filters", () =>
      verifyParticipants(page, member, person.id, email, path),
    );
    await t.test(
      "Project admin appointment and revocation update live permissions",
      () => verifyProjectAdmin(page, member, person.id, path),
    );
    await t.test(
      "Create a project from the list, reject duplicate names and stale edits, persist text and logo",
      () => verifyProjectEditor(page, other, client.id),
    );
    for (const project of [false, true])
      await t.test(
        (project ? "Project" : "Client") +
          " trash, restore, cancel and permanent deletion",
        () => verifyTrash(page, other, project),
      );
    for (const [area, endpoint, url] of [
      ["organization", "/api/admin/knowledge", "/settings#knowledge"],
      ["project", path + "/knowledge", path.slice(4) + "#knowledge"],
    ] as const) {
      await t.test(
        area + " knowledge editor, activation, preview and deletion",
        () => verifyKnowledge(page, member, endpoint, url),
      );
      await t.test(
        area + " knowledge byte quotas, duplicates and concurrent capacity",
        () => verifyKnowledgeLimits(api, other, endpoint),
      );
    }
    await t.test(
      "Organization boundaries for clients, projects, directory and knowledge",
      () =>
        verifyOrganizationBoundary(
          api,
          member,
          foreign,
          path,
          client.id,
          email,
        ),
    );
    await t.test(
      "The client project tab keeps its scope across search and state changes",
      async () => {
        const unrelated = await post(
          api,
          "/api/clients",
          { name: "Outside", description: "" },
          201,
        );
        await post(
          api,
          "/api/projects",
          { name: "Solstice other", description: "", clientId: unrelated.id },
          201,
        );
        await page.goto("/clients/" + client.id + "#projects");
        const filter = page.getByLabel("Cerca progetti", { exact: true });
        await filter.fill("Solstice");
        await filter.press("Enter");
        const matches = page.getByRole("link", { name: /^Solstice/ });
        await expect(matches).toHaveCount(11);
        await expect(
          page.getByRole("link", { name: "Solstice other" }),
        ).toHaveCount(0);
        await page.getByRole("tab", { name: /^Archiviati/ }).click();
        await expect(matches).toHaveText(["Solstice archive"]);
        await expect(page).toHaveURL(
          (url) =>
            url.hash === "#projects" &&
            url.searchParams.get("state") === "archived",
        );
        await page.reload();
        await expect(matches).toHaveText(["Solstice archive"]);
        await matches.click();
        await expect(page).toHaveURL(/\/projects\/[^/?]+\?from=client$/);
      },
    );
    await t.test(
      "A rejected project logo cannot leave a partial text update",
      () => verifyProjectConflict(page, other, path),
    );
    await t.test(
      "Knowledge writes respect membership, project boundaries and archived state",
      () => verifyReadOnlyKnowledge(api, member, path, client.id),
    );
    await diagnostics.assertClean();
  },
);
