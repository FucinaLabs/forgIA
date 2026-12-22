import {
  verifyInterruptedLogos,
  verifyResourceCrash,
} from "./api/logo-recovery";
import { mailLinks, tokenOf } from "../support/test-mail";
import sharp from "sharp";
import {
  verifyLogo,
  verifyOrganizationLogoConflict,
} from "./browser/access-logos";
import {
  integrationExec,
  upgradeIntegration,
} from "../support/integration-container";
import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import {
  chromium,
  expect,
  request,
  type APIRequestContext,
  type APIResponse,
  type Locator,
  type Page,
} from "@playwright/test";
import { totp } from "../support/totp";
import { createBrowserDiagnostics } from "../support/browser-diagnostics";
import { systemRoleCatalog } from "../../shared/access/system-roles";

const base = process.env.FORGIA_TEST_URL!;
const headers = { Origin: base };
const password = "Access suite password! 6295";
const button = (parent: Page | Locator, name: string) =>
  parent.getByRole("button", { name, exact: true });
async function json(response: APIResponse, status = 200) {
  assert.equal(
    response.status(),
    status,
    new URL(response.url()).pathname + " " + response.status(),
  );
  return response.json();
}
async function post(
  api: APIRequestContext,
  path: string,
  data: unknown,
  status = 200,
) {
  return json(await api.post(path, { data, headers }), status);
}
const identity = async (api: APIRequestContext) =>
  json(await api.get("/api/identity"));
async function login(
  api: APIRequestContext,
  email: string,
  secret?: string,
  credential = password,
) {
  await post(api, "/api/auth/sign-in/email", { email, password: credential });
  const uri: string =
    secret ??
    (
      await post(api, "/api/auth/two-factor/enable", {
        method: "totp",
        password: credential,
      })
    ).totpURI;
  await post(api, "/api/auth/two-factor/verify-totp", { code: totp(uri) });
  const { user } = await identity(api);
  assert.equal(user.email, email);
  return { id: user.id as string, uri };
}

test(
  "Organization membership, roles and account lifecycle",
  { timeout: 300000 },
  async (t) => {
    assert.equal(new URL(base).hostname, "127.0.0.1");
    assert.match(
      process.env.FORGIA_TEST_PROJECT ?? "",
      /^forgia-identity-test-[a-f0-9-]{36}$/,
    );
    const connectionString = process.env.FORGIA_TEST_DATABASE_URL!;
    assert.equal(new URL(connectionString).pathname, "/forgia_test");
    assert.equal(new URL(connectionString).hostname, "127.0.0.1");
    const db = new pg.Pool({ connectionString });
    const browser = await chromium.launch();
    const diagnostics = createBrowserDiagnostics(base);
    async function session() {
      const context = await browser.newContext({
        baseURL: base,
        viewport: { width: 1440, height: 1050 },
      });
      await diagnostics.attach(context);
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      return page;
    }
    const page = await session(),
      api = page.request;
    const memberPage = await session(),
      member = memberPage.request;
    const second = await request.newContext({ baseURL: base });
    const otherAdmin = await request.newContext({ baseURL: base });
    const anonymous = await request.newContext({ baseURL: base });
    t.after(async () => {
      await Promise.all([
        second.dispose(),
        otherAdmin.dispose(),
        anonymous.dispose(),
        browser.close(),
        db.end(),
      ]);
    });
    const scenario = async (name: string, run: () => Promise<void>) =>
      t.test(name, async () => {
        // Each scenario gets its own request budget in the disposable installation.
        await db.query("DELETE FROM public.forgia_rate_limit");
        await db.query('DELETE FROM public."rateLimit"');
        await run();
      });
    const adminEmail = "ada@example.test",
      email = "lina@example.test";
    await post(
      api,
      "/api/setup",
      {
        email: adminEmail,
        password,
        name: "Ada",
        instanceName: "Access",
        bootstrapToken: "integration-only-bootstrap-token-32-characters",
      },
      201,
    );
    const admin = await login(api, adminEmail);
    await login(otherAdmin, adminEmail, admin.uri);
    const { link } = await post(
      api,
      "/api/admin/invitations",
      { email, delivery: "link" },
      201,
    );
    await post(
      member,
      "/api/invitations/accept",
      { email, name: "Lina", password, token: tokenOf(link) },
      201,
    );
    const person = await login(member, email);
    await login(second, email, person.uri);
    const org = (await identity(api)).companyId;
    const { id: other } = await post(
      api,
      "/api/organizations",
      { name: "Other organization", description: "" },
      201,
    );
    const foreign = { "x-forgia-organization": other };
    const get = async (path: string) => json(await api.get(path));
    const { id: clientId } = await post(
      api,
      "/api/clients",
      { name: "Access client", description: "" },
      201,
    );
    const { id: projectId } = await post(
      api,
      "/api/projects",
      { name: "Access project", clientId, description: "" },
      201,
    );
    const assignments = "/api/admin/people/" + person.id + "/roles";
    const saveRoles = async (patch: Record<string, unknown>) =>
      json(
        await api.put(assignments, {
          headers,
          data: { ...(await get(assignments)).assignments, ...patch },
        }),
      );
    const members = (id: string, alias = "organizations") =>
      "/api/" + alias + "/" + id + "/members";
    const overview = "/api/admin/overview";
    const row = (address: string) =>
      page.getByRole("row").filter({ hasText: address });

    await scenario(
      "Both membership APIs enforce current grants across organizations and sessions",
      async () => {
        const paths = [members(other), members(other, "companies")];
        const verify = async (isAdmin: boolean) => {
          for (const path of paths) {
            const list = await get(path);
            assert.deepEqual(
              list.filter((user: { id: string }) => user.id === person.id),
              [
                {
                  id: person.id,
                  name: "Lina",
                  email,
                  isAdmin,
                  isInstallationAdmin: false,
                },
              ],
            );
            assert.equal(
              (await member.get(path, { headers: foreign })).status(),
              403,
            );
            await post(member, path, { email, isAdmin: true }, 403);
          }
          for (const actor of [member, second]) {
            assert.equal(
              (await actor.get(overview, { headers: foreign })).status(),
              isAdmin ? 200 : 403,
            );
            assert.equal(
              (
                await actor.get(overview, {
                  headers: { "x-forgia-organization": org },
                })
              ).status(),
              403,
            );
          }
        };
        for (const path of paths) {
          await post(anonymous, path, { email, isAdmin: true }, 401);
          await post(
            api,
            path,
            { email: "absent@example.test", isAdmin: true },
            404,
          );
        }
        await post(api, members(other), {
          email: email.toUpperCase(),
          isAdmin: false,
        });
        await verify(false);
        const results = await Promise.all(
          paths.map((path, i) =>
            (i ? otherAdmin : api).post(path, {
              headers,
              data: { email, isAdmin: true, expectedIsAdmin: false },
            }),
          ),
        );
        assert.deepEqual(results.map((r) => r.status()).sort(), [200, 409]);
        await verify(true);
        await post(otherAdmin, members(other, "companies"), {
          email,
          isAdmin: false,
          expectedIsAdmin: true,
        });
        await verify(false);
        await post(api, members(other), {
          email,
          isAdmin: true,
          expectedIsAdmin: false,
        });
        await verify(true);
      },
    );

    await scenario(
      "Retired granular access endpoints never change fixed assignments",
      async () => {
        const catalog = await get("/api/admin/roles"),
          previous = await get(assignments);
        const grants = { revision: 0, profileIds: [], overrides: [] },
          capabilities = { revision: 0, capabilityIds: [] };
        const fields = {
          scope: "company",
          name: "Obsolete",
          capabilityIds: [],
        };
        const oldPerson = "/api/admin/access/people/" + person.id;
        for (const [method, path, data] of [
          ["get", oldPerson, undefined],
          ["put", oldPerson, grants],
          ["put", "/api/admin/access/profiles/custom", capabilities],
          ["put", "/api/admin/project-profiles/custom", capabilities],
          ["post", "/api/admin/roles", fields],
          ["put", "/api/admin/roles/company/custom", { revision: 0, fields }],
          [
            "put",
            "/api/admin/roles/project/custom",
            { revision: 0, fields: { ...fields, scope: "project" } },
          ],
          [
            "put",
            "/api/admin/roles/system/system-project-admin",
            { ...capabilities, revision: 1 },
          ],
          [
            "put",
            "/api/projects/" + projectId + "/people/" + person.id,
            grants,
          ],
        ] as const) {
          for (const [actor, status] of [
            [anonymous, 401],
            [member, 403],
            [api, 410],
          ] as const)
            assert.equal(
              (await actor[method](path, { headers, data })).status(),
              status,
              path,
            );
        }
        assert.deepEqual(await get("/api/admin/roles"), catalog);
        assert.deepEqual(await get(assignments), previous);
      },
    );

    const dialog = page.getByRole("dialog");
    const openRole = async (name: string) => {
      await page.goto("/users#roles");
      await button(page, "Mostra utenti con ruolo " + name).click();
      await expect(dialog).toHaveAccessibleName("Utenti · " + name);
      return dialog.getByRole("table", { name: "Utenti con questo ruolo" });
    };
    const back = button(page, "Torna al mio account");
    async function checkPreview(mode: "role" | "user") {
      await expect(back).toBeVisible();
      await page.reload();
      await expect(back).toBeVisible();
      const current = await identity(api);
      assert.equal(current.preview.mode, mode);
      assert.equal(current.preview.actor.id, admin.id);
      assert.equal((await identity(otherAdmin)).user.id, admin.id);
      return current.user;
    }
    async function stop() {
      await back.click();
      await expect(page).toHaveURL(/\/users$/);
      await expect(back).toHaveCount(0);
      assert.equal((await identity(api)).user.id, admin.id);
      await get(overview);
    }
    await scenario(
      "Each fixed role can be previewed from its people dialog in read-only mode",
      async () => {
        for (const role of systemRoleCatalog) {
          await openRole(role.name);
          await button(dialog, "Anteprima ruolo").click();
          const user = await checkPreview("role");
          assert.match(user.id, /^preview:/);
          assert.equal(user.name, role.name);
          assert.equal(user.isInstallationAdmin, role.scope === "installation");
          assert.equal(
            (await api.get(overview)).status(),
            ["installation", "company"].includes(role.scope) ? 200 : 403,
          );
          const project = await get("/api/projects/" + projectId);
          assert.equal(
            project.capabilities.includes("project.update"),
            role.id !== "system-participant",
          );
          await post(
            api,
            "/api/clients",
            { name: "Forbidden", description: "" },
            403,
          );
          await stop();
          assert.equal(
            (
              await db.query('SELECT 1 FROM public."user" WHERE id=$1', [
                user.id,
              ])
            ).rowCount,
            0,
          );
        }
      },
    );

    await scenario(
      "Role assignees, project links and impersonation are session scoped and audited",
      async () => {
        await saveRoles({
          clientIds: [clientId],
          projectAdminIds: [projectId],
          projectParticipantIds: [],
        });
        for (const role of systemRoleCatalog.slice(2)) {
          if (role.id === "system-participant")
            await saveRoles({
              projectAdminIds: [],
              projectParticipantIds: [projectId],
            });
          const table = await openRole(role.name);
          await expect(table).toContainText(email);
          await expect(table).toContainText("Access client");
          if (role.scope === "project")
            await expect(
              table
                .getByRole("row")
                .filter({ hasText: email })
                .getByRole("link", { name: /Access project/ }),
            ).toHaveAttribute("href", "/projects/" + projectId);
          const search = dialog.getByLabel("Cerca nella tabella");
          await search.fill("missing");
          await expect(table).not.toContainText(email);
          await search.fill("lina");
          await expect(table).toContainText(email);
          await page.keyboard.press("Escape");
          await expect(dialog).toHaveCount(0);
        }
        await saveRoles({ companyAdmin: true });
        const table = await openRole("Amministratore dell’organizzazione");
        await button(
          table.getByRole("row").filter({ hasText: email }),
          "Impersona",
        ).click();
        assert.equal((await checkPreview("user")).id, person.id);
        await post(api, members(other), { email, isAdmin: false }, 403);
        const created = await post(
          api,
          "/api/clients",
          { name: "By Lina", description: "" },
          201,
        );
        await stop();
        assert.equal((await get("/api/clients/" + created.id)).name, "By Lina");
        assert.equal(
          (
            await db.query(
              "SELECT 1 FROM public.forgia_impersonation_action WHERE actor_id=$1 AND target_id=$2 AND path='/api/clients' AND method='POST'",
              [admin.id, person.id],
            )
          ).rowCount,
          1,
        );
        await memberPage.goto("/users");
        await expect(
          memberPage.getByRole("table", { name: "Utenti" }),
        ).toContainText(email);
        await post(
          member,
          "/api/impersonation/role",
          { scope: "installation", id: "system-installation-admin" },
          403,
        );
        await memberPage.goto("/invitations");
        await button(memberPage, "Invita").click();
        const draft = memberPage.getByRole("dialog", { name: "Invita" });
        await draft
          .getByLabel("Email", { exact: true })
          .fill("rejected@example.test");
        await saveRoles({ companyAdmin: false });
        const blocked = memberPage.waitForResponse(
          (r) =>
            r.url().endsWith("/api/invitations") &&
            r.request().method() === "POST",
        );
        await button(draft, "Crea invito").click();
        assert.equal((await blocked).status(), 403);
        await expect(draft.getByLabel("Link personale")).toHaveCount(0);
        assert.equal(
          (
            await db.query(
              "SELECT 1 FROM organization_default.forgia_invitation WHERE email='rejected@example.test'",
            )
          ).rowCount,
          0,
        );
        for (const actor of [member, second]) {
          await post(
            actor,
            "/api/admin/invitations",
            { email: "rejected@example.test", delivery: "link" },
            403,
          );
          assert.equal(
            (await actor.get(overview, { headers: foreign })).status(),
            200,
          );
        }
        await memberPage.reload();
        await expect(memberPage).not.toHaveURL(/\/invitations/);
      },
    );
    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"], {
        origin: base,
      });
    async function select(label: string, value: string) {
      await button(dialog, label).click();
      await page.getByRole("option", { name: value, exact: true }).click();
    }
    const copied = async (label: string) => {
      const value = await dialog
        .getByLabel(label, { exact: true })
        .inputValue();
      assert.ok(tokenOf(value));
      await button(dialog, "Copia link").click();
      await expect
        .poll(
          async () =>
            (await page.evaluate(() => navigator.clipboard.readText())) ===
            value,
        )
        .toBe(true);
      return value;
    };
    const mailAddress = "posta@example.test";
    const preview = (link: string, status = 200) =>
      post(
        anonymous,
        "/api/invitations/preview",
        { token: tokenOf(link) },
        status,
      );
    await scenario(
      "Changed invitation lifetime applies only to new links, including after reload",
      async () => {
        const previous = await post(
          api,
          "/api/invitations",
          { email: "previous@example.test", delivery: "link" },
          201,
        );
        await page.goto("/settings#invitations");
        const duration = page.getByLabel("Durata dei nuovi inviti (ore)");
        await duration.fill("721");
        assert.equal(
          await duration.evaluate(
            (element: HTMLInputElement) => element.validity.rangeOverflow,
          ),
          true,
        );
        for (const value of [0, 721]) {
          assert.equal(
            (
              await api.patch("/api/admin/settings", {
                headers,
                data: { invitationTtlHours: value },
              })
            ).status(),
            400,
          );
        }
        await duration.fill("1");
        const updated = page.waitForResponse(
          (r) =>
            r.url().endsWith("/api/admin/settings") &&
            r.request().method() === "PATCH",
        );
        await button(page, "Salva durata").click();
        assert.equal((await updated).status(), 200);
        await expect(
          page.getByText("Impostazioni salvate.", { exact: true }),
        ).toBeVisible();
        await page.reload();
        await expect(duration).toHaveValue("1");
        assert.equal(
          (await preview(previous.link)).expiresAt,
          previous.invitation.expiresAt,
        );
        assert.equal(
          (await get("/api/invitations/settings")).invitationTtlHours,
          1,
        );
        const foreignSettings = await json(
          await api.get("/api/invitations/settings", { headers: foreign }),
        );
        assert.notEqual(foreignSettings.invitationTtlHours, 1);
      },
    );
    async function invite(
      address: string,
      status: "sent" | "failed" | "not-requested",
    ) {
      await button(page, "Invita").click();
      await dialog.getByLabel("Email", { exact: true }).fill(address);
      if (status !== "not-requested")
        await select("Consegna", "Invia per email");
      const created = page.waitForResponse(
        (r) =>
          r.url().endsWith("/api/invitations") &&
          r.request().method() === "POST",
      );
      const start = Date.now();
      await button(dialog, "Crea invito").click();
      const response = await created;
      assert.equal(response.status(), 201);
      const result = await response.json();
      assert.equal(result.emailStatus, status);
      assert.equal(result.invitation.email, address);
      const expiry = Date.parse(result.invitation.expiresAt);
      assert.ok(
        expiry >= start + 3600000 - 2000 &&
          expiry <= Date.now() + 3600000 + 2000,
      );
      assert.ok((await copied("Link personale")) === result.link);
      const info = await preview(result.link);
      assert.equal(info.email, address);
      assert.equal(info.expiresAt, result.invitation.expiresAt);
      await button(dialog, "Nascondi").click();
      await expect(dialog.getByLabel("Link personale")).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await page.reload();
      await expect(button(page, "Invita")).toBeVisible();
      assert.ok(
        !(await page.evaluate(
          (token) =>
            JSON.stringify(localStorage).includes(token) ||
            document.documentElement.outerHTML.includes(token),
          tokenOf(result.link),
        )),
      );
      return result;
    }
    await scenario(
      "Invite page copies, hides and replaces links, delivering a single usable invitation over TLS",
      async () => {
        await page.goto("/invitations");
        const initial = await invite(mailAddress, "not-requested");
        const delivered = await invite(mailAddress, "sent");
        await preview(initial.link, 404);
        const received = mailLinks(mailAddress);
        assert.equal(received.length, 1);
        assert.ok(received[0] === delivered.link);
        await post(
          anonymous,
          "/api/invitations/accept",
          {
            email: mailAddress,
            name: "Petra",
            password,
            token: tokenOf(received[0]!),
          },
          201,
        );
        await preview(delivered.link, 404);
        await post(
          api,
          "/api/admin/invitations/" + delivered.invitation.id + "/revoke",
          {},
          409,
        );
        await post(
          member,
          "/api/invitations",
          { email: "refused@example.test", delivery: "link" },
          403,
        );
      },
    );
    await scenario(
      "SMTP rejection leaves a usable fallback until an administrator revokes it",
      async () => {
        await page.goto("/invitations");
        const fallback = await invite("bounce@example.test", "failed");
        assert.equal(mailLinks("bounce@example.test").length, 0);
        const path =
          "/api/admin/invitations/" + fallback.invitation.id + "/revoke";
        await post(member, path, {}, 403);
        await preview(fallback.link);
        await post(api, path, {});
        await preview(fallback.link, 404);
        await post(api, path, {}, 409);
      },
    );
    await scenario(
      "Assisted recovery, reset and enrollment invalidate both sessions and obsolete links",
      async () => {
        await page.goto("/users");
        const path = "/api/admin/people/" + person.id + "/recovery";
        const recover = async (mode: string, send = false) => {
          await button(row(email), "Recupero accesso").click();
          await expect(dialog).toHaveAccessibleName("Recupero accesso · Lina");
          await expect(
            dialog.getByLabel("Link personale di recupero"),
          ).toHaveCount(0);
          if (mode !== "reset-mfa")
            await select(
              "Operazione di recupero",
              mode === "full-link"
                ? "Link completo (password + reset MFA)"
                : "Link per reimpostare la password",
            );
          if (send) await select("Consegna", "Invia per email");
          const response = page.waitForResponse(
            (r) => r.url().endsWith(path) && r.request().method() === "POST",
          );
          await button(dialog, "Esegui recupero").click();
          const result = await response;
          assert.equal(result.status(), 200);
          const body = await result.json();
          assert.equal(body.mode, mode);
          if (mode === "reset-mfa") {
            await expect(page.getByText(/^MFA reimpostata\./)).toBeVisible();
            assert.equal(body.link, undefined);
          } else {
            assert.ok(
              (await copied("Link personale di recupero")) === body.link,
            );
            if (send) {
              assert.equal(body.emailStatus, "sent");
              assert.ok(mailLinks(email).at(-1) === body.link);
            }
          }
          await dialog.getByText("Chiudi", { exact: true }).click();
          await expect(dialog).toHaveCount(0);
          return body.link as string;
        };
        async function revoked(mfa: boolean) {
          for (const actor of [member, second]) {
            assert.equal((await identity(actor)).state, "anonymous");
            assert.equal(
              (await actor.get(overview, { headers: foreign })).status(),
              401,
            );
          }
          assert.equal(
            (
              await db.query('SELECT 1 FROM public.session WHERE "userId"=$1', [
                person.id,
              ])
            ).rowCount,
            0,
          );
          assert.equal(
            (
              await db.query(
                'SELECT 1 FROM public."twoFactor" WHERE "userId"=$1',
                [person.id],
              )
            ).rowCount,
            mfa ? 1 : 0,
          );
          await page.reload();
          await expect(row(email)).toContainText(
            mfa ? "Attiva" : "Da configurare",
          );
        }
        const invalid = async (link: string) =>
          post(
            anonymous,
            "/api/recovery/preview",
            { token: tokenOf(link) },
            404,
          );
        const old = await recover("password-link");
        const delivered = await recover("password-link", true);
        assert.equal(mailLinks(email).length, 1);
        await invalid(old);
        const token = tokenOf(delivered);
        const next = "Fresh credential 6678!";
        assert.deepEqual(
          await post(anonymous, "/api/recovery/complete", {
            token,
            password: next,
          }),
          { resetMfa: false },
        );
        await revoked(true);
        await login(member, email, person.uri, next);
        await login(second, email, person.uri, next);
        const unused = await recover("password-link");
        await recover("reset-mfa");
        await invalid(unused);
        await revoked(false);
        const enrolled = await login(member, email, undefined, next);
        assert.ok(enrolled.uri !== person.uri);
        await login(second, email, enrolled.uri, next);
        const complete = await recover("full-link", true);
        assert.equal((await identity(member)).user.id, person.id);
        const recipient = await session();
        await recipient.goto(complete);
        await expect(
          recipient.getByLabel("Nuova password", { exact: true }),
        ).toBeVisible();
        assert.equal(new URL(recipient.url()).hash, "");
        const final = "Updated account 3489!";
        await recipient
          .getByLabel("Nuova password", { exact: true })
          .fill(final);
        await recipient
          .getByLabel("Conferma password", { exact: true })
          .fill(final);
        await button(recipient, "Aggiorna password").click();
        await expect(
          recipient.getByRole("heading", { name: "Password aggiornata" }),
        ).toBeVisible();
        await invalid(complete);
        await revoked(false);
        await post(
          anonymous,
          "/api/auth/sign-in/email",
          { email, password: next },
          401,
        );
        const restored = await login(member, email, undefined, final);
        await login(second, email, restored.uri, final);
        assert.equal(
          (await second.get(overview, { headers: foreign })).status(),
          200,
        );
      },
    );
    await scenario(
      "The users directory keeps search and role filters when switching views",
      async () => {
        await db.query(`INSERT INTO public."user"(id,name,email)
      SELECT gen_random_uuid()::text,'Sample '||n,'sample'||n||'@example.test' FROM generate_series(10,32) n`);
        // The SSR input must not accept text before Vue has attached its handlers.
        const ssr = await browser.newContext({
          baseURL: base,
          javaScriptEnabled: false,
          storageState: await page.context().storageState(),
        });
        try {
          const preview = await ssr.newPage();
          await preview.goto("/users");
          await expect(preview.getByLabel("Cerca utenti")).toBeDisabled();
          await expect(
            preview
              .getByRole("row")
              .getByRole("button", { name: "Ruoli", exact: true })
              .first(),
          ).toBeDisabled();
        } finally {
          await ssr.close();
        }
        await page.goto("/users");
        const search = page.getByLabel("Cerca utenti");
        const users = page.getByRole("table", { name: "Utenti", exact: true });
        await expect(search).toBeEnabled();
        await search.fill("Sample");
        await expect(
          page.getByText("Totale: 23", { exact: true }),
        ).toBeVisible();
        await expect(users.locator("tbody tr")).toHaveCount(20);
        await button(page, "Pagina seguente").click();
        await expect(users.locator("tbody tr")).toHaveCount(3);
        await search.fill("LINA");
        await expect(users).toContainText(email);
        await expect(users.locator("tbody tr")).toHaveCount(1);
        await button(page, "Mostra a schede").click();
        const cards = page.locator('div[aria-label="Utenti"]');
        await expect(cards).toContainText(email);
        await expect(cards).not.toContainText(adminEmail);
        await button(page, "Filtra per ruolo").click();
        await page.getByRole("option", { name: /Gestore cliente/ }).click();
        await expect(cards).toContainText(email);
        await expect(page).toHaveURL(/role=.*system-client-manager/);
        await page.reload();
        await expect(search).toHaveValue("LINA");
        await expect(cards).toContainText(email);
        await search.fill("Ada");
        await expect(cards).toContainText("Nessuna persona");
        await button(page, "Mostra tabella").click();
        await expect(users).toContainText("Nessuna persona");
        await button(page, "Filtra per ruolo").click();
        await page.getByRole("option", { name: "Tutti i ruoli" }).click();
        await expect(users).toContainText(adminEmail);
        await page.goto("/users#roles");
        await page.getByLabel("Cerca ruoli").fill("cliente");
        await expect(
          page.getByRole("table", { name: "Ruoli" }).locator("tbody tr"),
        ).toHaveCount(1);
        await button(page, "Mostra a schede").click();
        await expect(
          button(page, "Mostra utenti con ruolo Gestore cliente"),
        ).toBeVisible();
        await expect(
          button(page, "Mostra utenti con ruolo Amministratore di ForgIA"),
        ).toHaveCount(0);
      },
    );
    await scenario(
      "Removing a membership preserves the second organization, deleting the account closes both sessions",
      async () => {
        const path = "/api/admin/people/" + person.id;
        const remaining = async () =>
          (
            await db.query(
              "SELECT organization_id FROM public.forgia_organization_member WHERE person_id=$1",
              [person.id],
            )
          ).rows
            .map((r) => r.organization_id)
            .sort();
        const confirmation = page.getByRole("dialog", {
          name: "Conferma rimozione utente",
        });
        const confirm = button(confirmation, "Rimuovi utente");
        const field = confirmation.getByLabel("Per confermare, inserisci:");
        for (const global of [false, true]) {
          await page.goto("/users");
          await button(row(email), "Rimuovi utente").click();
          const choice = page.getByRole("dialog", {
            name: "Rimuovi utente",
            exact: true,
          });
          await choice
            .getByRole("radio")
            .nth(global ? 1 : 0)
            .check();
          await button(choice, "Continua").click();
          await field.fill("wrong@example.test");
          await expect(confirm).toBeDisabled();
          await button(confirmation, "Annulla").click();
          await expect(choice).toBeVisible();
          assert.deepEqual(await remaining(), [org, other].sort());
          await button(choice, "Continua").click();
          await field.fill(email);
          const removed = page.waitForResponse(
            (r) => r.url().endsWith(path) && r.request().method() === "DELETE",
          );
          await confirm.click();
          assert.equal((await removed).status(), 200);
          await expect(row(email)).toHaveCount(0);
          await page.reload();
          await expect(row(adminEmail)).toBeVisible();
          await expect(row(email)).toHaveCount(0);
          assert.deepEqual(await remaining(), global ? [] : [other]);
          for (const actor of [member, second]) {
            assert.equal(
              (await actor.get(overview, { headers: foreign })).status(),
              global ? 401 : 200,
            );
            assert.equal(
              (
                await actor.get(overview, {
                  headers: { "x-forgia-organization": org },
                })
              ).status(),
              global ? 401 : 403,
            );
            const current = await identity(actor);
            if (global) assert.equal(current.state, "anonymous");
            else assert.equal(current.organizationId, other);
          }
          if (!global) {
            await post(api, members(org), { email, isAdmin: false });
            const { assignments: roles } = await get(assignments);
            assert.deepEqual(roles.clientIds, []);
            assert.deepEqual(roles.projectParticipantIds, []);
          }
        }
        assert.equal(
          (
            await db.query('SELECT 1 FROM public."user" WHERE id=$1', [
              person.id,
            ])
          ).rowCount,
          0,
        );
        assert.equal(
          (
            await db.query('SELECT 1 FROM public.session WHERE "userId"=$1', [
              person.id,
            ])
          ).rowCount,
          0,
        );
      },
    );
    for (const [type, id] of [
      ["organizations", org],
      ["clients", clientId],
      ["projects", projectId],
    ])
      await scenario(
        type + " logo crop, replacement, cancellation and confirmed deletion",
        () => verifyLogo(page, "/" + type + "/" + id),
      );
    for (const [kind, id] of [
      ["clients", clientId],
      ["projects", projectId],
    ] as const) {
      await scenario(
        kind +
          " logo survives a crash during replacement and concurrent updates",
        async () => {
          const color = (background: string) =>
            sharp({
              create: { width: 24, height: 24, channels: 3, background },
            })
              .png()
              .toBuffer();
          await verifyResourceCrash(
            db,
            org,
            kind,
            id,
            api,
            await color("#773311"),
            await color("#336699"),
          );
        },
      );
    }
    await scenario(
      "A stale organization logo draft cannot overwrite a concurrent upload",
      () => verifyOrganizationLogoConflict(page, otherAdmin, org),
    );
    await scenario(
      "The text, directory, audit and encrypted logo roll back together on storage and commit failures",
      async () => {
        const path = members(org).replace("/members", "/photo");
        const directory = async () =>
          (await get("/api/organizations")).find(
            (item: { id: string }) => item.id === org,
          );
        const old = await directory();
        const png = await sharp({
          create: { width: 64, height: 64, channels: 3, background: "#092efa" },
        })
          .png()
          .toBuffer();
        const initial = await api.put(path + "?revision=" + old.revision, {
          headers: { ...headers, "content-type": "image/png" },
          data: png,
        });
        assert.equal(initial.status(), 200);
        const before = await directory();
        const profile = {
          name: "Uncommitted",
          description: "Uncommitted profile",
        };
        const url = path + "?revision=" + before.revision;
        const change = (buffer: Buffer) =>
          api.put(url, {
            headers,
            multipart: {
              ...profile,
              logo: { name: "new.png", mimeType: "image/png", buffer },
            },
          });
        const remove = () =>
          api.delete(path, {
            headers,
            data: { revision: before.revision, profile },
          });
        const logoDir = "/var/lib/forgia/files/logos/" + org;
        const read = async () => ({
          directory: await directory(),
          settings: (await get(overview)).settings,
          bytes: await (await otherAdmin.get(path)).body(),
          files: integrationExec("forgia", ["ls", "-a", logoDir]).toString(),
          audit: (
            await db.query(
              "SELECT action,id FROM organization_default.forgia_audit WHERE action IN ('instance.settings.updated','company.photo.updated','company.photo.removed') ORDER BY id",
            )
          ).rows,
        });
        const expected = await read();
        assert.equal(
          (
            await api.delete(path, {
              headers: { ...headers, ...foreign },
              data: { revision: before.revision, profile },
            })
          ).status(),
          403,
        );
        const malformed = await api.put(url, {
          headers: {
            ...headers,
            "content-type": "multipart/form-data; boundary=broken",
          },
          data: Buffer.from(
            '--broken\r\nContent-Disposition: form-data; name="logo"\r\n\r\ntruncated',
          ),
        });
        assert.equal(malformed.status(), 400);
        assert.deepEqual(await read(), expected);
        assert.equal((await change(Buffer.from("invalid"))).status(), 400);
        assert.deepEqual(await read(), expected);
        // Simulate an unavailable volume in the isolated application container.
        const replacement = await sharp(png).negate().png().toBuffer();
        integrationExec("forgia", ["mv", logoDir, logoDir + ".offline"]);
        try {
          integrationExec("forgia", ["touch", logoDir]);
          assert.equal((await change(replacement)).status(), 500);
        } finally {
          integrationExec("forgia", ["unlink", logoDir]);
          integrationExec("forgia", ["mv", logoDir + ".offline", logoDir]);
        }
        assert.deepEqual(await read(), expected);
        await db.query(`
        CREATE FUNCTION organization_default.reject_logo_commit() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN RAISE EXCEPTION 'fixture rollback'; END $$;
        CREATE CONSTRAINT TRIGGER reject_logo_commit AFTER UPDATE ON organization_default.forgia_organization_photo
          DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION organization_default.reject_logo_commit();
      `);
        try {
          for (const write of [() => change(replacement), remove]) {
            assert.equal((await write()).status(), 500);
            assert.deepEqual(await read(), expected);
          }
        } finally {
          await db.query(
            "DROP TRIGGER reject_logo_commit ON organization_default.forgia_organization_photo; DROP FUNCTION organization_default.reject_logo_commit()",
          );
        }
        await verifyInterruptedLogos(db, org, logoDir, () =>
          change(replacement),
        );
        assert.deepEqual(await read(), expected);
        assert.equal((await remove()).status(), 200);
        assert.equal((await directory()).name, profile.name);
        assert.equal((await directory()).revision, before.revision + 1);
        assert.equal(
          (await get(overview)).settings.description,
          profile.description,
        );
        assert.equal((await api.get(path)).status(), 404);
      },
    );
    await scenario(
      "The shipped migrator preserves a pre-077 organization, its logo and both sessions across a web restart",
      async () => {
        const photo = members(org).replace("/members", "/photo");
        const expected = (await get("/api/organizations")).find(
          (item: { id: string }) => item.id === org,
        );
        const legacy = await sharp({
          create: { width: 40, height: 40, channels: 3, background: "#60aabb" },
        })
          .png()
          .toBuffer();
        await upgradeIntegration(async () => {
          await db.query(
            "UPDATE organization_default.forgia_organization_photo SET content=$1,has_photo=true WHERE id=1",
            [legacy],
          );
          for (const kind of ["client", "project"]) {
            const set = await db.query(
              `UPDATE organization_default.forgia_${kind}_photo SET content=$1,stored_on_disk=false WHERE ${kind}_id=$2`,
              [legacy, kind === "client" ? clientId : projectId],
            );
            assert.equal(set.rowCount, 1);
          }
          await db.query(`BEGIN;
          ALTER TABLE organization_default.forgia_organization_photo DROP COLUMN file_id;
          ALTER TABLE organization_default.forgia_client_photo DROP COLUMN file_id;
          ALTER TABLE organization_default.forgia_project_photo DROP COLUMN file_id;
          DELETE FROM organization_default.forgia_migration WHERE name IN ('077_organization_logo_version.sql','078_resource_logo_version.sql');
          UPDATE public.forgia_organization SET schema_version='prior' WHERE schema_name='organization_default';
          COMMIT`);
        });
        await expect
          .poll(
            async () =>
              (await api.get("/api/health").catch(() => null))?.status(),
            { timeout: 20000 },
          )
          .toBe(200);
        assert.equal(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM organization_default.forgia_migration WHERE name IN ('077_organization_logo_version.sql','078_resource_logo_version.sql')",
            )
          ).rows[0].n,
          2,
        );
        for (const [kind, id] of [
          ["clients", clientId],
          ["projects", projectId],
        ]) {
          const path = "/api/" + kind + "/" + id;
          assert.deepEqual(
            await (await otherAdmin.get(path + "/photo")).body(),
            legacy,
          );
          const revision = (await get(path)).revision;
          assert.equal(
            (
              await api.put(path + "/photo?revision=" + revision, {
                headers: { ...headers, "content-type": "image/png" },
                data: legacy,
              })
            ).status(),
            200,
          );
          assert.equal((await get(path)).revision, revision + 1);
          assert.equal((await otherAdmin.get(path + "/photo")).status(), 200);
        }
        assert.deepEqual(await (await otherAdmin.get(photo)).body(), legacy);
        const after = (await get("/api/organizations")).find(
          (item: { id: string }) => item.id === org,
        );
        assert.equal(after.name, expected.name);
        assert.equal(after.revision, expected.revision);
        const update = await api.put(photo + "?revision=" + after.revision, {
          headers: { ...headers, "content-type": "image/png" },
          data: legacy,
        });
        assert.equal(update.status(), 200);
        const stored = (
          await db.query(
            "SELECT content,file_id,revision FROM organization_default.forgia_organization_photo WHERE id=1",
          )
        ).rows[0];
        assert.equal(stored.content, null);
        assert.ok(stored.file_id);
        assert.equal(stored.revision, after.revision + 1);
        const current = await otherAdmin.get(photo);
        assert.equal(current.status(), 200);
        assert.equal((await sharp(await current.body()).metadata()).width, 40);
      },
    );
    await diagnostics.assertClean();
  },
);
