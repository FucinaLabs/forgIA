import { verifyMonitor } from "./browser/monitor-data";
import { verifyTickets } from "./browser/integration-tickets";
import { verifyAi } from "./browser/integration-ai";
import assert from "node:assert/strict";
import test from "node:test";
import { chromium, request, type APIRequestContext } from "@playwright/test";
import { createBrowserDiagnostics } from "../support/browser-diagnostics";
import { totp } from "../support/totp";
import { read, post, expectStatus } from "./browser/resource-actions";

const base = process.env.FORGIA_TEST_URL!;
const password = "Integration testing 462! instance";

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
  "AI accounts and ticket systems in an isolated installation",
  { timeout: 300000 },
  async (t) => {
    assert.equal(new URL(base).hostname, "127.0.0.1");
    assert.match(
      process.env.FORGIA_TEST_PROJECT ?? "",
      /^forgia-identity-test-[a-f0-9-]{36}$/,
    );
    const browser = await chromium.launch({
      args: [
        "--no-proxy-server",
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      ],
    });
    const diagnostics = createBrowserDiagnostics(base);
    const context = await browser.newContext({
      baseURL: base,
      permissions: ["clipboard-read", "clipboard-write"],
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
        instanceName: "Integrations",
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
    await expectStatus(await member.get("/api/ai"), 403);
    await post(
      member,
      "/api/ai",
      { action: "start", provider: "anthropic" },
      403,
    );
    const client = await post(
      api,
      "/api/clients",
      { name: "Demo", description: "" },
      201,
    );
    const { id } = await post(
      api,
      "/api/projects",
      { name: "Integration QA", description: "", clientId: client.id },
      201,
    );
    const path = "/api/projects/" + id;
    await post(api, path + "/people/add", {
      personId: person.id,
      revision: (await read(api, path)).revision,
    });
    assert.deepEqual((await read(member, "/api/ai")).items, []);
    await verifyAi(t, page, other, member);
    await verifyTickets(t, page, other, member, id);
    await verifyMonitor(t, page, member, email, admin.id);
    await diagnostics.assertClean();
  },
);
