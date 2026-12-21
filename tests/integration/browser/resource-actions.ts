import assert from "node:assert/strict";
import type {
  Page,
  Locator,
  APIRequestContext,
  APIResponse,
} from "@playwright/test";

export const headers = { Origin: process.env.FORGIA_TEST_URL! };
export const button = (root: Page | Locator, name: string) =>
  root.getByRole("button", { name, exact: true });
export const dialog = (page: Page, name: string) =>
  page.getByRole("dialog", { name, exact: true });
export async function expectStatus(response: APIResponse, expected: number) {
  assert.equal(
    response.status(),
    expected,
    new URL(response.url()).pathname + " " + response.status(),
  );
  return response.json();
}
export const read = async (api: APIRequestContext, path: string) =>
  expectStatus(await api.get(path), 200);
export const post = async (
  api: APIRequestContext,
  path: string,
  data: unknown,
  status = 200,
) => expectStatus(await api.post(path, { headers, data }), status);
export async function submit(
  page: Page,
  control: Locator,
  method: string,
  path: string,
  status = 200,
) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) =>
        r.request().method() === method && new URL(r.url()).pathname === path,
    ),
    control.click(),
  ]);
  assert.equal(
    response.status(),
    status,
    method + " " + path + " " + response.status(),
  );
}

export async function choose(page: Page, label: string, value: string) {
  await page.getByLabel(label, { exact: true }).click();
  await page.getByRole("option", { name: value, exact: true }).click();
}
export async function menu(
  page: Page,
  kind: "cliente" | "progetto",
  action: string,
) {
  await button(page, "Azioni del " + kind).click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}
