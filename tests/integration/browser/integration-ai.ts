import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import {
  expect,
  type APIRequestContext,
  type Page,
  type Locator,
} from "@playwright/test";
import { type AiConnection, aiLabels } from "../../../shared/schemas/ai";

import { button, dialog, read, post, choose } from "./resource-actions";

const path = "/api/ai";
const gpt = "GPT / OpenAI";
const keyTab = { name: "OpenAI (API Key)" };
const row = (page: Page, name: string) =>
  page.getByRole("row").filter({ has: page.getByText(name, { exact: true }) });
const result = (page: Page, action: string) =>
  page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === path &&
      r.request().method() === "POST" &&
      r.request().postDataJSON().action === action,
  );
async function command(
  page: Page,
  control: Locator,
  action: string,
  status = 200,
) {
  const [response] = await Promise.all([result(page, action), control.click()]);
  assert.equal(response.status(), status, action);
  const data = await response.json();
  assert.doesNotMatch(
    JSON.stringify(data),
    /fixture-(refresh|only|key|pin|grant)|credential|apiKey/,
  );
  return data;
}
async function add(page: Page, name: string) {
  await button(page, "Aggiungi integrazione").click();
  return page.getByRole("menuitem", { name, exact: true });
}
async function accounts(api: APIRequestContext): Promise<AiConnection[]> {
  const { items } = await read(api, path);
  assert.doesNotMatch(
    JSON.stringify(items),
    /credential|apiKey|fixture-(refresh|only|key|pin|grant)/,
  );
  return items;
}
async function account(api: APIRequestContext, provider: string) {
  const item = (await accounts(api)).find((r) => r.provider === provider);
  assert.ok(item, provider);
  return item;
}

export async function verifyAi(
  t: TestContext,
  page: Page,
  other: APIRequestContext,
  member: APIRequestContext,
) {
  const api = page.request;
  await t.test(
    "Closing OAuth during start revokes the delayed session and allows a new sign-in",
    async () => {
      await page.goto("/integrations");
      const release = Promise.withResolvers<void>(),
        ready = Promise.withResolvers<string>();
      const item = await add(page, "Claude");
      await page.route(
        "**/api/ai",
        async (route) => {
          const response = await route.fetch();
          const { id } = await response.json();
          ready.resolve(id);
          await release.promise;
          await route.fulfill({ response });
        },
        { times: 1 },
      );
      try {
        await item.click();
        await expect(dialog(page, "Collega Claude")).toBeVisible();
        await ready.promise;
        await button(dialog(page, "Collega Claude"), "Annulla").click();
        await expect(button(page, "Aggiungi integrazione")).toBeEnabled();
        await command(page, await add(page, gpt), "start");
        const cancelled = result(page, "cancel");
        release.resolve();
        const id = await ready.promise;
        assert.equal((await cancelled).request().postDataJSON().id, id);
        await post(other, path, { action: "poll", id }, 404);
        await command(page, button(dialog(page, gpt), "Annulla"), "cancel");
      } finally {
        release.resolve();
      }
    },
  );
  await t.test("Failed OAuth start can be restarted explicitly", async () => {
    await page.goto("/integrations");
    const item = await add(page, "Claude");
    await page.route(
      "**/api/ai",
      (route) =>
        route.fulfill({ status: 400, json: { message: "Start unavailable" } }),
      { times: 1 },
    );
    await command(page, item, "start", 400);
    const modal = dialog(page, "Collega Claude");
    await command(page, button(modal, "Riprova"), "start");
    await expect(modal.getByLabel("Fixture account")).toBeVisible();
    await command(page, button(modal, "Annulla"), "cancel");
  });
  for (const [provider, name] of [
    ["openai-codex", gpt],
    ["github-copilot", "GitHub Copilot"],
    ["anthropic", "Claude"],
  ] as const) {
    await t.test(
      name + " OAuth, protected prompts and persisted selection",
      async () => {
        await page.goto("/integrations");
        const modal = dialog(page, name === gpt ? name : "Collega " + name);
        const { id, prompt } = await command(
          page,
          await add(page, name),
          "start",
        );
        // The provider cannot approve until the user has copied the code.
        // Hold only the network request, leaving the application's timer running.
        const approve = Promise.withResolvers<void>();
        if (provider === "github-copilot")
          await page.route(
            "**/api/ai",
            async (route) => {
              await approve.promise;
              await route.continue();
            },
            { times: 1 },
          );
        try {
          const link = modal.getByRole("link");
          await expect(link).toHaveAttribute(
            "href",
            "https://login.example.test/" + provider,
          );
          await expect(link).toHaveAttribute("target", "_blank");
          await expect(link).toHaveAttribute("rel", /noopener/);
          await post(member, path, { action: "cancel", id }, 404);
          if (provider === "github-copilot") {
            const copy = button(modal, "Copia codice di accesso");
            // Chromium permits writes with transient activation even without a grant.
            await page.evaluate(
              `Object.defineProperty(navigator.clipboard,"writeText",{configurable:true,value:()=>Promise.reject(new DOMException("Denied","NotAllowedError"))})`,
            );
            await copy.click();
            await expect(modal.getByRole("alert")).toContainText("manualmente");
            await page.evaluate(() =>
              Reflect.deleteProperty(navigator.clipboard, "writeText"),
            );
            await copy.click();
            await expect(modal.getByText("Codice copiato.")).toBeVisible();
            assert.equal(
              await page.evaluate(() => navigator.clipboard.readText()),
              "TEST-CODE",
            );
          }
        } finally {
          approve.resolve();
        }
        if (provider === "anthropic") {
          const next = button(modal, "Continua");
          await choose(page, "Fixture account", "Work");
          const secret = await command(page, next, "answer");
          assert.notEqual(secret.prompt.id, prompt.id);
          const stale = {
            action: "answer",
            id,
            step: prompt.id,
            answer: "work",
          };
          await post(member, path, stale, 404);
          await post(other, path, stale, 502);
          const pin = modal.getByLabel("Fixture PIN");
          await expect(pin).toHaveAttribute("type", "password");
          await pin.fill("fixture-pin");
          const manual = await command(page, next, "answer");
          assert.equal(manual.prompt.type, "manual_code");
          await expect(next).toBeDisabled();
          await modal.getByLabel("Fixture authorization").fill("fixture-grant");
          assert.deepEqual(await command(page, next, "answer"), {
            id,
            state: "complete",
          });
        } else {
          const response = await result(page, "poll");
          assert.deepEqual(await response.json(), { id, state: "complete" });
        }
        const model = dialog(page, "Scegli modello");
        await choose(page, "Modello", "Alternative model");
        await command(page, button(model, "Salva"), "configure");
        await page.reload();
        await expect(row(page, aiLabels[provider])).toContainText(
          "Alternative model",
        );
        const saved = await account(other, provider);
        assert.equal(saved.model, "fixture-alternative");
        assert.equal(saved.isDefault, provider === "openai-codex");
        await post(other, path, { action: "poll", id }, 404);
        assert.deepEqual(await accounts(member), []);
      },
    );
  }
  await t.test(
    "Refused challenge and superseded login leave previous credentials unchanged",
    async () => {
      const initial = await account(api, "anthropic");
      await page.goto("/integrations");
      const start = { action: "start", provider: "anthropic" };
      const old = await post(other, path, start);
      const { id } = await command(
        page,
        button(row(page, "Claude"), "Ricollega account"),
        "start",
      );
      await post(other, path, { action: "poll", id: old.id }, 404);
      await choose(page, "Fixture account", "Refuse");
      const modal = dialog(page, "Collega Claude");
      assert.deepEqual(
        await command(page, button(modal, "Continua"), "answer"),
        { id, state: "failed" },
      );
      await expect(modal).toContainText("Accesso AI non riuscito");
      await command(page, button(modal, "Annulla"), "cancel");
      await post(api, path, { action: "poll", id }, 404);
      assert.deepEqual(await account(api, "anthropic"), initial);
    },
  );
  for (const provider of [
    "openai",
    "google",
    "opencode",
    "openai-compatible",
  ] as const) {
    const label = aiLabels[provider];
    await t.test(
      label + " credentials, failed discovery and saved model after reload",
      async () => {
        await page.goto("/integrations");
        const name = provider === "openai" ? gpt : label;
        const item = await add(page, name);
        const modal = dialog(page, name);
        if (provider === "openai") {
          const { id } = await command(page, item, "start");
          await command(page, modal.getByRole("tab", keyTab), "cancel");
          await post(other, path, { action: "poll", id }, 404);
        } else await item.click();
        const compatible = provider === "openai-compatible";
        const key = modal.getByLabel(
          compatible ? "Chiave API (opzionale)" : "Chiave API",
          { exact: true },
        );
        await expect(key).toHaveAttribute("type", "password");
        const next = button(modal, "Continua");
        if (compatible) {
          const url = modal.getByLabel("URL base");
          await expect(url).toHaveValue("http://localhost:11434/v1");
          await url.fill("https://example.test/v1?query=rejected");
          await command(page, next, "connectKey", 400);
          await url.fill("http://localhost:11434/v1/");
        } else {
          await key.fill("invalid");
          await command(page, next, "connectKey", 400);
          await key.fill("  fixture-key-" + provider + " ");
        }
        assert.equal(
          (await accounts(api)).some((i) => i.provider === provider),
          false,
        );
        await command(page, next, "connectKey");
        await expect(key).toHaveValue("");
        const save = button(modal, "Salva");
        if (compatible) {
          await expect(save).toBeDisabled();
          await modal.getByPlaceholder("llama3.2").fill("local-model");
        } else await choose(page, "Modello", "Fixture large");
        if (provider === "google") await modal.getByRole("checkbox").click();
        await command(page, save, "configure");
        await page.reload();
        const saved = await account(other, provider);
        assert.equal(
          saved.model,
          compatible ? "local-model" : provider + "-large",
        );
        if (compatible)
          assert.equal(saved.baseUrl, "http://localhost:11434/v1");
        assert.equal(saved.isDefault, provider === "google");
        await expect(row(page, label)).toContainText(
          compatible ? "local-model" : "Fixture large",
        );
        assert.deepEqual(await accounts(member), []);
      },
    );
  }
  await t.test(
    "Disconnect is versioned, personal and cancels pending reauthorization",
    async () => {
      await page.goto("/integrations");
      const start = await post(other, path, {
        action: "start",
        provider: "anthropic",
      });
      const revoke = async (label: string, status = 200) => {
        await button(row(page, label), "Scollega").click();
        const modal = dialog(page, "Scollega account AI");
        const confirm = button(modal, "Scollega");
        await modal.getByPlaceholder("Digita SCOLLEGA").fill("wrong");
        await expect(confirm).toBeDisabled();
        await modal.getByPlaceholder("Digita SCOLLEGA").fill("SCOLLEGA");
        await command(page, confirm, "disconnect", status);
      };
      await revoke("Claude");
      await post(other, path, { action: "poll", id: start.id }, 404);
      await page.reload();
      await expect(row(page, "Claude")).toHaveCount(0);
      const connect = {
        action: "connectKey",
        provider: "google",
        apiKey: "fixture-key-google",
      };
      await post(member, path, connect);
      const theirs = await account(member, "google");
      await button(row(page, "Gemini"), "Scollega").click();
      await button(dialog(page, "Scollega account AI"), "Annulla").click();
      const before = await account(other, "google");
      assert.ok(before.isDefault);
      await post(other, path, { ...connect, apiKey: "invalid" }, 400);
      assert.deepEqual(await account(api, "google"), before);
      await post(other, path, connect);
      await revoke("Gemini", 409);
      assert.ok((await account(api, "google")).revision > before.revision);
      await page.reload();
      await revoke("Gemini");
      await page.reload();
      await expect(row(page, "OpenCode")).toBeVisible();
      await expect(row(page, "Gemini")).toHaveCount(0);
      const left = await accounts(other);
      assert.ok(
        !left.some(
          (item) =>
            item.isDefault || ["google", "anthropic"].includes(item.provider),
        ),
      );
      assert.deepEqual(await account(member, "google"), theirs);
      assert.doesNotMatch(
        await page.evaluate(() =>
          JSON.stringify([
            localStorage,
            sessionStorage,
            document.documentElement.outerHTML,
          ]),
        ),
        /fixture-(refresh|only|key|pin|grant)/,
      );
    },
  );
}
