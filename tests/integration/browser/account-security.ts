import assert from "node:assert/strict";
import {
  expect,
  type Page,
  type APIRequestContext,
  type Locator,
} from "@playwright/test";
import { mailLinks, tokenOf } from "../../support/test-mail";
import { totp } from "../../support/totp";
import { button, post, read, submit } from "./resource-actions";

const base = process.env.FORGIA_TEST_URL!;
export async function verifyProfile(
  page: Page,
  name: string,
  email: string,
  role: string,
) {
  await page.goto("/profile");
  await page.reload();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  await expect(page.locator("dl dd")).toHaveText([email, role, "Attiva"]);
  const security = page.getByRole("link", { name: "Gestisci MFA" });
  await security.press("Enter");
  await expect(page).toHaveURL(base + "/security");
}
async function paste(page: Page, field: Locator, value: string) {
  await page.bringToFront();
  await page.evaluate((text) => navigator.clipboard.writeText(text), value);
  await field.focus();
  await page.keyboard.press("Control+v");
  assert.ok((await field.inputValue()) === value);
  await page.evaluate(() => navigator.clipboard.writeText(""));
}
export async function verifyLocalizedForm(page: Page) {
  for (const english of [false, true]) {
    await page
      .context()
      .addCookies([
        { url: base, name: "forgia-language", value: english ? "en" : "it" },
      ]);
    await page.goto("/login");
    const field = page.getByLabel("Password", { exact: true });
    await expect(field).toBeEnabled();
    await expect(field).toHaveAttribute("autocomplete", "current-password");
    await expect(field).toHaveAttribute("type", "password");
    await paste(page, field, "temporary masked phrase");
    await field.evaluate((el: HTMLInputElement) => el.setSelectionRange(2, 7));
    const show = button(page, english ? "Show content" : "Mostra contenuto");
    await show.click();
    await expect(field).toBeFocused();
    await expect(field).toHaveAttribute("type", "text");
    assert.deepEqual(
      await field.evaluate((el: HTMLInputElement) => [
        el.selectionStart,
        el.selectionEnd,
      ]),
      [2, 7],
    );
    const hide = button(page, english ? "Hide content" : "Nascondi contenuto");
    await expect(hide).toHaveAttribute("aria-pressed", "true");
    await hide.press("Space");
    await expect(field).toHaveAttribute("type", "password");
    await expect(show).toHaveAttribute("aria-pressed", "false");
    await page.getByLabel("Email", { exact: true }).fill("broken@local");
    await field.fill("");
    await field.press("Enter");
    await expect(
      page.getByText(
        english ? "Enter a valid email address." : "Inserisci un’email valida.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      page.getByText(
        english ? "Enter your password." : "Inserisci la password.",
        { exact: true },
      ),
    ).toBeVisible();
    await page.reload();
    await expect(field).toHaveValue("");
  }
}
async function challenge(page: Page, email: string, password: string) {
  await page.getByLabel("Email", { exact: true }).fill(email);
  const secret = page.getByLabel("Password", { exact: true });
  await secret.fill(password);
  await secret.press("Enter");
  await expect(page.getByLabel("Codice a 6 cifre")).toBeVisible();
  assert.equal((await read(page.request, "/api/identity")).state, "anonymous");
}
export async function verifyCodes(
  page: Page,
  login: Page,
  email: string,
  password: string,
  old: string[],
) {
  await page.goto("/security");
  const field = page.getByLabel("Conferma la tua password");
  const generate = button(page, "Genera nuovi codici");
  const path = "/api/auth/two-factor/generate-backup-codes";
  await field.fill("Wrong credential 572!");
  await submit(page, generate, "POST", path, 400);
  const listing = page.locator(".backup-codes code");
  await expect(listing).toHaveCount(0);
  await field.fill(password);
  await submit(page, generate, "POST", path);
  await expect(listing).toHaveCount(10);
  const codes = await listing.allTextContents();
  assert.equal(new Set(codes).size, 10);
  assert.ok(codes.every((code) => code.length > 0 && !old.includes(code)));
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    button(page, "Scarica i codici").press("Enter"),
  ]);
  const text = await (await file.createReadStream()).toArray();
  const lines = Buffer.concat(text).toString().trim().split("\n");
  assert.ok(
    lines[0]?.includes(email) &&
      lines.slice(-10).every((code, i) => code === codes[i]),
  );
  await file.delete();
  const home = page.getByRole("link", {
    name: "Vai alla panoramica",
    exact: true,
  });
  await expect(home).toHaveCount(0);
  await page.getByRole("checkbox").press("Space");
  await expect(home).toBeVisible();
  await page.reload();
  await expect(generate).toBeVisible();
  await expect(listing).toHaveCount(0);
  assert.ok(
    await page.evaluate(
      (values) =>
        values.every(
          (code) =>
            ![
              document.documentElement.outerHTML,
              JSON.stringify(localStorage),
              JSON.stringify(sessionStorage),
            ].some((source) => source.includes(code)),
        ),
      codes,
    ),
  );
  await login.goto("/login");
  const useBackup = button(login, "Non hai l’app? Usa un codice di recupero");
  const otp = login.getByLabel("Codice a 6 cifre");
  const backup = login.getByLabel("Codice di recupero", { exact: true });
  await challenge(login, email, password);
  await otp.fill("abc");
  await otp.press("Enter");
  await expect(login.getByText("Inserisci il codice a 6 cifre.")).toBeVisible();
  await useBackup.press("Enter");
  await expect(backup).toHaveValue("");
  await backup.fill("unfinished");
  await button(login, "Usa l’app autenticatore").press("Space");
  await expect(otp).toHaveValue("");
  await button(login, "Torna all’accesso").click();
  await expect(login.getByLabel("Password", { exact: true })).toHaveValue("");
  await challenge(login, email, password);
  await useBackup.click();
  const verify = async (code: string, status: number) => {
    await backup.fill("");
    await paste(login, backup, code);
    await submit(
      login,
      button(login, "Verifica e accedi"),
      "POST",
      "/api/auth/two-factor/verify-backup-code",
      status,
    );
  };
  await verify(old[0]!, 401);
  assert.equal((await read(login.request, "/api/identity")).state, "anonymous");
  await verify(codes[0]!, 200);
  await expect(login).toHaveURL(base + "/");
  await login.reload();
  assert.equal((await read(login.request, "/api/identity")).user.email, email);
  await post(login.request, "/api/auth/sign-out", {});
  await login.goto("/login");
  await challenge(login, email, password);
  await useBackup.click();
  await verify(codes[0]!, 401);
  await verify(codes[1]!, 200);
  await expect(login).toHaveURL(base + "/");
}
export async function verifyRecovery(
  page: Page,
  member: APIRequestContext,
  email: string,
  password: string,
  uri: string,
) {
  const path = "/api/recovery/";
  async function requestLink(address: string) {
    await page.goto("/recovery");
    await page.getByLabel("Email", { exact: true }).fill(address);
    const [response] = await Promise.all([
      page.waitForResponse(base + path + "request"),
      button(page, "Invia link di recupero").press("Enter"),
    ]);
    assert.equal(response.status(), 200);
    assert.deepEqual(await response.json(), { ok: true });
    await expect(
      page
        .locator(".forgia-notification")
        .filter({ hasText: "Richiesta elaborata" }),
    ).toBeVisible();
  }
  for (const address of ["unknown@example.test", "bounce@example.test"]) {
    await requestLink(address);
    assert.equal(mailLinks(address).length, 0);
  }
  await requestLink(email.toUpperCase());
  const [first] = mailLinks(email);
  assert.ok(first);
  await requestLink(email);
  const links = mailLinks(email);
  assert.equal(links.length, 2);
  const current = links[1]!;
  assert.ok(first !== current);
  assert.equal(new URL(current).pathname, "/recovery");
  assert.ok(!new URL(current).search);
  await post(page.request, path + "preview", { token: tokenOf(first) }, 404);
  await page.goto(current);
  const next = "Updated password 42! abc";
  await page.getByLabel("Nuova password", { exact: true }).fill("short");
  await expect(page).toHaveURL(base + "/recovery");
  const confirmation = page.getByLabel("Conferma password", { exact: true });
  await confirmation.fill("mismatch");
  const save = button(page, "Aggiorna password");
  await save.click();
  await expect(page.getByText("Usa almeno 12 caratteri.")).toBeVisible();
  await expect(page.getByText("Le password non coincidono.")).toBeVisible();
  await page.getByLabel("Nuova password", { exact: true }).fill(next);
  await confirmation.fill(next);
  await submit(page, save, "POST", path + "complete");
  await expect(
    page.getByRole("heading", { name: "Password aggiornata" }),
  ).toBeVisible();
  assert.equal((await read(member, "/api/identity")).state, "anonymous");
  await post(
    page.request,
    path + "complete",
    { token: tokenOf(current), password },
    400,
  );
  await post(page.request, "/api/auth/sign-in/email", { email, password }, 401);
  await page.getByRole("link", { name: "Vai all’accesso" }).click();
  await challenge(page, email, next);
  const otp = page.getByLabel("Codice a 6 cifre");
  await expect(otp).toHaveAttribute("inputmode", "numeric");
  await expect(otp).toHaveAttribute("autocomplete", "one-time-code");
  await paste(page, otp, totp(uri));
  await otp.press("Enter");
  await expect(page).toHaveURL(base + "/");
  await page.reload();
  assert.equal((await read(page.request, "/api/identity")).user.email, email);
}
