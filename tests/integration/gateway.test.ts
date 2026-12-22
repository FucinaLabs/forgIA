import test from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import pg from "pg";
import { tokenOf } from "../support/test-mail";
import { compose, provision } from "../support/gateway";
import { post } from "./browser/resource-actions";
import { enroll, password } from "./browser/enrollment";
import { postNode } from "../../runner/transport";
import type { Intent } from "../../shared/schemas/gateway";

const base = process.env.FORGIA_TEST_URL!;
const endpoint = "/api/gateway";
type Demo = typeof import("./browser/gateway-form");
test(
  "Browser → Platform → outbound Gateway → synthetic sensor",
  { timeout: 120000 },
  async (t) => {
    assert.equal(new URL(base).hostname, "127.0.0.1");
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await (await browser.newContext({ baseURL: base })).newPage();
    const member = await (
      await browser.newContext({ baseURL: base })
    ).newPage();
    const email = "lab@example.test",
      other = "peer@example.test";
    const api = page.request;
    await post(
      api,
      "/api/setup",
      {
        email,
        password,
        name: "Lab",
        instanceName: "Isolated",
        bootstrapToken: "integration-only-bootstrap-token-32-characters",
      },
      201,
    );
    const { actor, company: organization } = await enroll(api, email);
    const { link } = await post(
      api,
      "/api/admin/invitations",
      { email: other, delivery: "link" },
      201,
    );
    await post(
      member.request,
      "/api/invitations/accept",
      { email: other, name: "Peer", password, token: tokenOf(link) },
      201,
    );
    const peer = await enroll(member.request, other);
    const secret = "synthetic-" + randomBytes(24).toString("hex");
    const lab = await provision(organization, actor, secret);
    t.after(() => lab.cleanup());
    const { domain, gateway } = lab.grant;
    const intent: Intent = {
      v: 1,
      organization,
      domain,
      gateway,
      epoch: 1,
      actor,
      connection: randomUUID(),
      connector: "sensor",
      version: 1,
      destination: "workshop",
      operation: "put",
      revision: 0,
      requestId: randomUUID(),
    };
    const prepare = { action: "prepare", intent };
    await post(api, endpoint, prepare, 503);
    await post(member.request, endpoint, prepare, 403);
    await post(
      api,
      endpoint,
      { ...prepare, intent: { ...intent, organization: randomUUID() } },
      403,
    );
    await assert.rejects(
      postNode(
        lab.origin + "/v1/gateway",
        lab.ca,
        undefined,
        { action: "poll", domain },
        AbortSignal.timeout(6000),
      ),
      { status: 403 },
    );
    const online = async () =>
      (await post(api, endpoint, { action: "status", domain })).online;
    lab.start();
    await expect.poll(online, { timeout: 10000 }).toBe(true);
    await post(
      api,
      endpoint,
      { ...prepare, intent: { ...intent, destination: "untrusted" } },
      409,
    );
    await post(
      api,
      endpoint,
      { ...prepare, intent: { ...intent, version: 2 } },
      409,
    );

    const surfaces: string[] = [];
    const origins = new Set<string>();
    const captures: Promise<void>[] = [];
    page.on("request", (r) => {
      origins.add(new URL(r.url()).origin);
      surfaces.push(r.url(), JSON.stringify(r.headers()), r.postData() ?? "");
    });
    page.on("response", (r) => {
      surfaces.push(JSON.stringify(r.headers()));
      if (
        ["fetch", "document", "xhr"].includes(r.request().resourceType()) &&
        r.status() !== 304
      )
        captures.push(
          r.text().then((s) => {
            surfaces.push(s);
          }),
        );
    });
    page.on("console", (m) => surfaces.push(m.text()));
    page.on("pageerror", (e) => surfaces.push(e.message));
    assert.equal((await page.goto("/profile"))?.status(), 200);
    // Only a test form. The trust list is supplied independently of the Web API.
    const bundle = await build({
      entryPoints: ["tests/integration/browser/gateway-form.ts"],
      bundle: true,
      format: "iife",
      globalName: "GW",
      platform: "browser",
      write: false,
    });
    await page.route("**/gw-bundle.js", (route) =>
      route.fulfill({
        contentType: "application/javascript",
        body: bundle.outputFiles[0]!.text,
      }),
    );
    await page.addScriptTag({ url: base + "/gw-bundle.js" });
    await page.evaluate(() => {
      const input = document.createElement("input");
      input.id = "test-credential";
      input.type = "password";
      input.autocomplete = "off";
      document.body.appendChild(input);
    });
    async function exchange(request: Intent, value: string) {
      await page.locator("#test-credential").fill(value);
      return page.evaluate(
        async ({ request, directory, endpoint }) => {
          return (
            window as Window & typeof globalThis & { GW: Demo }
          ).GW.exchange(request, directory, endpoint);
        },
        { request, directory: lab.pinned, endpoint },
      );
    }
    const failed = await exchange(
      { ...intent, requestId: randomUUID() },
      secret + "-invalid",
    );
    assert.equal(failed.code, 409);
    assert.equal(lab.checks(), 1);
    // Hold the real server reply and break the HTTP response after commit.
    let lost: string | undefined;
    await page.route("**/api/gateway", async (route) => {
      if (route.request().postDataJSON().action !== "submit")
        return route.continue();
      const reply = await route.fetch({ maxRetries: 0 });
      lost = (await reply.json()).response;
      await route.abort("connectionreset");
    });
    const first = await exchange(intent, secret);
    await page.unroute("**/api/gateway");
    assert.equal(first.code, 0);
    assert.ok(lost);
    assert.equal(first.ack, null);
    assert.equal(lab.checks(), 2);
    assert.ok(await lab.sealed());
    await post(
      member.request,
      endpoint,
      {
        ...prepare,
        intent: {
          ...intent,
          actor: peer.actor,
          revision: 1,
          requestId: randomUUID(),
        },
      },
      409,
    );
    await lab.stop();
    await expect.poll(online, { timeout: 8000 }).toBe(false);
    lab.start();
    await expect.poll(online, { timeout: 10000 }).toBe(true);
    assert.equal((await post(api, endpoint, first.command)).response, lost);
    assert.equal(lab.checks(), 2);
    const samples: number[] = [];
    for (let revision = 1; revision <= 8; revision++) {
      const start = performance.now();
      const update = await exchange(
        { ...intent, requestId: randomUUID(), revision },
        secret,
      );
      samples.push(Math.round(performance.now() - start));
      assert.equal(update.ack?.revision, revision + 1);
    }
    t.diagnostic(
      "Gateway PUT ms (browser, prepare + submit + verify) " +
        samples.join(","),
    );
    await post(api, endpoint, first.command, 409);
    const revoke = await exchange(
      { ...intent, requestId: randomUUID(), revision: 9, operation: "revoke" },
      "",
    );
    assert.equal(revoke.ack?.status, "revoked");
    assert.equal(lab.checks(), 10);
    await post(api, endpoint, prepare, 409);
    const pool = new pg.Pool({
      connectionString: process.env.FORGIA_TEST_DATABASE_URL,
    });
    try {
      await pool.query(
        `UPDATE session SET "createdAt"=now()-interval '10 minutes' WHERE "userId"=$1`,
        [actor],
      );
      await post(api, endpoint, prepare, 403);
    } finally {
      await pool.end();
    }
    await lab.revoke();
    await post(
      member.request,
      endpoint,
      {
        ...prepare,
        intent: { ...intent, actor: peer.actor, connection: randomUUID() },
      },
      403,
    );
    surfaces.push(
      JSON.stringify(await page.context().storageState({ indexedDB: true })),
      await page.evaluate(async () => {
        const items = [
          JSON.stringify(sessionStorage),
          JSON.stringify(performance.getEntriesByType("resource")),
          document.documentElement.outerHTML,
        ];
        for (const name of await caches.keys()) {
          const cache = await caches.open(name);
          for (const key of await cache.keys())
            items.push(key.url, await (await cache.match(key))!.text());
        }
        return JSON.stringify(items);
      }),
    );
    assert.equal((await page.reload())?.status(), 200);
    await Promise.all(captures);
    assert.deepEqual([...origins], [base]);
    const dump = compose(
      "exec",
      "-T",
      "database",
      "pg_dump",
      "-U",
      "forgia",
      "-d",
      "forgia_test",
      "--data-only",
    );
    assert.ok(dump.includes("gateway.put.submit.confirmed"));
    surfaces.push(dump, compose("logs", "--no-color"), ...lab.logs);
    assert.ok(
      surfaces.every((item) => !item.includes(secret)),
      "sensitive output",
    );
    assert.ok(await lab.sealed());
  },
);
