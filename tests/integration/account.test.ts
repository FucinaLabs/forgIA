import {
  rowActions,
  focusReturn,
  busyConfirm,
} from "./browser/account-dialogs";
import { verifyTheme } from "./browser/account-theme";
import { verifySearch, verifyPicker } from "./browser/account-navigation";
import {
  catalog,
  dashboard,
  favorites,
  retryPanels,
} from "./browser/account-dashboard";
import test from "node:test";
import pg from "pg";
import assert from "node:assert/strict";
import { chromium, expect, type APIRequestContext } from "@playwright/test";
import { createBrowserDiagnostics } from "../support/browser-diagnostics";
import { totp } from "../support/totp";
import { tokenOf } from "../support/test-mail";
import { read, post } from "./browser/resource-actions";
import {
  verifyProfile,
  verifyCodes,
  verifyRecovery,
  verifyLocalizedForm,
} from "./browser/account-security";

const base = process.env.FORGIA_TEST_URL!;
const password = "Isolated account 445! test";
async function enroll(api: APIRequestContext, email: string) {
  await post(api, "/api/auth/sign-in/email", { email, password });
  const result = await post(api, "/api/auth/two-factor/enable", {
    method: "totp",
    password,
  });
  await post(api, "/api/auth/two-factor/verify-totp", {
    code: totp(result.totpURI),
  });
  const identity = await read(api, "/api/identity");
  assert.equal(identity.user.email, email);
  return {
    uri: result.totpURI as string,
    codes: result.backupCodes as string[],
    company: identity.companyId as string,
  };
}

test(
  "Account and shared controls on an isolated installation",
  { timeout: 300000 },
  async (t) => {
    assert.equal(new URL(base).hostname, "127.0.0.1");
    assert.match(
      process.env.FORGIA_TEST_PROJECT ?? "",
      /^forgia-identity-test-[a-f0-9-]{36}$/,
    );
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const diagnostics = createBrowserDiagnostics(base);
    async function session() {
      const context = await browser.newContext({
        baseURL: base,
        viewport: { width: 1480, height: 1080 },
        permissions: ["clipboard-read", "clipboard-write"],
      });
      await diagnostics.attach(context);
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      return page;
    }
    const owner = await session(),
      member = await session();
    const api = owner.request;
    const root = "ora@example.test",
      email = "mia@example.test";
    await post(
      api,
      "/api/setup",
      {
        email: root,
        password,
        name: "Ora",
        instanceName: "Controls",
        bootstrapToken: "integration-only-bootstrap-token-32-characters",
      },
      201,
    );
    const admin = await enroll(api, root);
    for (const address of [email, "bounce@example.test"]) {
      const { link } = await post(
        api,
        "/api/admin/invitations",
        { email: address, delivery: "link" },
        201,
      );
      await post(
        member.request,
        "/api/invitations/accept",
        {
          email: address,
          name: address === email ? "Mia" : "Bounce",
          password,
          token: tokenOf(link),
        },
        201,
      );
    }
    const person = await enroll(member.request, email);
    await t.test(
      "Profile shows the active identity, MFA and changes of organization role",
      async () => {
        await verifyProfile(owner, "Ora", root, "Amministratore di ForgIA");
        await verifyProfile(member, "Mia", email, "Account personale");
        for (const isAdmin of [true, false]) {
          await post(api, "/api/organizations/" + admin.company + "/members", {
            email,
            isAdmin,
            expectedIsAdmin: !isAdmin,
          });
          await verifyProfile(
            member,
            "Mia",
            email,
            isAdmin
              ? "Amministratore dell’organizzazione"
              : "Account personale",
          );
        }
      },
    );
    await t.test(
      "Empty active lists show zero rather than an error",
      async () => {
        await owner.goto("/");
        await expect(
          owner.getByText("Nessuna risorsa visibile.", { exact: true }),
        ).toHaveCount(2);
        await expect(
          owner.getByRole("main").getByText("0", { exact: true }),
        ).toHaveCount(2);
      },
    );
    const data = await catalog(api);
    await t.test("Active counts, links and empty scoped panels", () =>
      dashboard(owner, member, data),
    );
    await t.test(
      "Both types of favorites persist and link to their resources",
      () => favorites(owner, member, data),
    );
    await t.test("Every failed dashboard panel keeps its own retry", () =>
      retryPanels(owner),
    );
    await t.test(
      "Secret controls preserve selection, paste and localize validation",
      async () => verifyLocalizedForm(await session()),
    );
    await t.test(
      "Backup codes rotate, survive reload only offline and are single-use across sessions",
      async () =>
        verifyCodes(member, await session(), email, password, person.codes),
    );
    await t.test(
      "Anonymous SMTP request, replacement, reset and TOTP login",
      async () =>
        verifyRecovery(
          await session(),
          member.request,
          email,
          password,
          person.uri,
        ),
    );
    await t.test(
      "SMTP rejects a registered address and only the latest delivered link is consumed",
      async () => {
        const connectionString = process.env.FORGIA_TEST_DATABASE_URL!;
        assert.equal(new URL(connectionString).hostname, "127.0.0.1");
        assert.equal(new URL(connectionString).pathname, "/forgia_test");
        const db = new pg.Client({ connectionString });
        await db.connect();
        try {
          const { rows } =
            await db.query(`SELECT u.email, r.delivery_status AS status,
           r.used_at IS NOT NULL AS used, r.revoked_at IS NOT NULL AS revoked
           FROM public.forgia_recovery_token r JOIN public."user" u ON u.id = r.user_id
           ORDER BY r.created_at`);
          assert.equal(rows[0]?.email, "bounce@example.test");
          assert.equal(rows[0]?.status, "failed");
          assert.deepEqual(rows.slice(1), [
            { email, status: "sent", used: false, revoked: true },
            { email, status: "sent", used: true, revoked: false },
          ]);
        } finally {
          await db.end();
        }
      },
    );
    await t.test(
      "Theme controls, clipboard, random palette, cancel and reload",
      () => verifyTheme(owner),
    );
    for (const kind of ["clients", "projects"] as const)
      await t.test(kind + " breadcrumb navigation, pages and states", () =>
        verifyPicker(owner, data, kind),
      );
    await t.test(
      "Shared paging, URL filters and immediate or delayed search",
      () => verifySearch(owner),
    );
    await t.test(
      "Keyboard activation of row actions and contextual links",
      () => rowActions(owner),
    );
    for (const kind of ["cliente", "progetto"] as const)
      await t.test(
        kind + " split button and return of focus on cancel and Escape",
        () =>
          focusReturn(
            owner,
            kind,
            (kind === "cliente" ? data.clients : data.projects)[0]!.id,
          ),
      );
    await t.test(
      "Typed confirmation via clipboard and dismissal while busy",
      () => busyConfirm(owner, data.clients[20]!.id),
    );
    await diagnostics.assertClean();
  },
);
