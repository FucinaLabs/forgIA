import { flushBrowserCoverage } from "../../support/browser-coverage";
import type { BrowserDiagnostics } from "../../support/browser-diagnostics";
import { setColorMode } from "../../support/color-mode";
import { contrast } from "../../../shared/appearance/themes";
import assert from "node:assert/strict";
import type { Page } from "@playwright/test";
export async function verifyPreferencesBrowser(
  admin: Page,
  member: Page,
  base: string,
  diagnostics: BrowserDiagnostics,
) {
  const page = admin;
  await page.goto(base + "/profile");
  await page.getByRole("heading", { name: "Profilo", exact: true }).waitFor();
  await page
    .getByRole("button", { name: "Informazioni sulla versione", exact: true })
    .click();
  const versions = page.getByRole("dialog", { name: "Versioni", exact: true });
  await versions.getByText("ForgIA", { exact: true }).waitFor();
  await versions
    .getByText("Pi (versione del progetto)", { exact: true })
    .waitFor();
  await versions.getByText("Node.js", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await versions.waitFor({ state: "hidden" });
  const select = async (_label: string, option: string) => {
    await changeLanguage(page, option);
  };
  assert.equal(
    await page
      .getByRole("button", { name: "Palette colori", exact: true })
      .count(),
    0,
  );
  const openEditor = async () => {
    await page
      .getByRole("button", { name: "Menu account", exact: true })
      .click();
    await page
      .getByRole("menuitem", { name: /^(Aspetto|Appearance)$/, exact: true })
      .click();
    await page
      .getByRole("dialog", { name: /^(Aspetto|Appearance)$/, exact: true })
      .waitFor();
    assert.equal(new URL(page.url()).pathname, "/profile");
  };
  assert.equal(
    await page.locator("html").getAttribute("data-density"),
    "compact",
  );
  await openEditor();
  const editor = page.getByRole("dialog");
  await editor.evaluate(async (dialog) => {
    await Promise.all(
      dialog
        .getAnimations()
        .map((animation) => animation.finished.catch(() => undefined)),
    );
  });
  const dialogHeight = await editor.evaluate(
    (dialog) => dialog.getBoundingClientRect().height,
  );
  for (const section of ["Dimensioni", "Lingua", "Colori"]) {
    await editor.getByRole("tab", { name: section, exact: true }).click();
    assert.equal(
      await editor.evaluate((dialog) => dialog.getBoundingClientRect().height),
      dialogHeight,
      `Dialog height stays fixed on ${section}`,
    );
  }
  const settingsLayout = editor.locator(".ds-settings-tabs");
  const settingsNav = settingsLayout.locator(".ds-settings-nav");
  const settingsContent = settingsLayout.locator(
    '[data-slot="content"]:visible',
  );
  const layoutBefore = await settingsLayout.evaluate((root) => {
    const nav = root.querySelector(".ds-settings-nav")!;
    return {
      top: root.getBoundingClientRect().top,
      navTop: nav.getBoundingClientRect().top,
    };
  });
  assert.ok(Math.abs(layoutBefore.top - layoutBefore.navTop) < 2);
  const flushEdges = await settingsNav.evaluate((nav) => {
    const body = nav.closest(".ds-settings-body")!.getBoundingClientRect();
    const rect = nav.getBoundingClientRect();
    return {
      top: Math.abs(body.top - rect.top),
      left: Math.abs(body.left - rect.left),
      bottom: Math.abs(body.bottom - rect.bottom),
    };
  });
  assert.ok(
    Object.values(flushEdges).every((distance) => distance < 2),
    "Sidebar reaches the body edges",
  );
  const navAppearance = await settingsNav.evaluate((nav) => {
    const trigger = nav.querySelector('[role="tab"]')!;
    const style = getComputedStyle(nav);
    const probe = document.createElement("span");
    probe.style.height = "var(--ds-control-height)";
    probe.style.position = "absolute";
    nav.append(probe);
    const control = probe.getBoundingClientRect().height;
    probe.remove();
    return {
      background: style.backgroundColor,
      height: trigger.getBoundingClientRect().height,
      control,
    };
  });
  assert.equal(navAppearance.background, "rgba(0, 0, 0, 0)");
  assert.ok(
    navAppearance.height <= navAppearance.control * 2,
    "Settings tabs stay compact",
  );
  await settingsContent.evaluate((content) => {
    content.scrollTop = content.scrollHeight;
  });
  const navAfterScroll = await settingsNav.evaluate(
    (nav) => nav.getBoundingClientRect().top,
  );
  assert.equal(
    navAfterScroll,
    layoutBefore.navTop,
    "Settings navigation stays fixed while content scrolls",
  );
  await settingsContent.evaluate((content) => {
    content.scrollTop = 0;
  });
  await editor.getByRole("tab", { name: "Dimensioni", exact: true }).click();
  await editor
    .getByRole("radio", { name: "Confortevole", exact: true })
    .check();
  assert.equal(
    await editor
      .getByLabel("Anteprima delle dimensioni", { exact: true })
      .evaluate((element) => getComputedStyle(element).fontSize),
    "16px",
    "The size preview changes without applying the draft to the page",
  );
  assert.equal(
    await page.locator("html").getAttribute("data-density"),
    "compact",
  );
  await editor.getByRole("tab", { name: "Colori", exact: true }).click();
  const backgroundInput = editor.getByRole("textbox", {
    name: "Codice colore Sfondo",
  });
  const beforeRandom = await backgroundInput.inputValue();
  await page.evaluate(() => {
    (
      window as Window & { originalRandom?: typeof Math.random }
    ).originalRandom = Math.random;
    Math.random = () => 0.875;
  });
  await editor.getByRole("button", { name: "Genera palette casuale" }).focus();
  await page.keyboard.press("Enter");
  assert.ok(contrast(await backgroundInput.inputValue(), "#ffffff") > 4.5);
  await page.evaluate(() => {
    Math.random = () => 0.125;
  });
  await page.keyboard.press("Enter");
  assert.ok(contrast(await backgroundInput.inputValue(), "#000000") > 4.5);
  await page.evaluate(() => {
    const state = window as Window & { originalRandom?: typeof Math.random };
    Math.random = state.originalRandom!;
    delete state.originalRandom;
  });
  assert.notEqual(await backgroundInput.inputValue(), beforeRandom);
  assert.equal(await page.locator("html").getAttribute("data-palette"), "mint");
  await editor.getByRole("button", { name: "Porcellana", exact: true }).click();
  await editor.getByRole("button", { name: "Annulla", exact: true }).click();
  await editor.waitFor({ state: "hidden" });
  assert.equal(await page.locator("html").getAttribute("data-palette"), "mint");
  assert.equal(
    await page.locator("html").getAttribute("data-density"),
    "compact",
  );
  await openEditor();
  await editor.getByRole("tab", { name: "Dimensioni", exact: true }).click();
  await editor.getByRole("radio", { name: "Standard", exact: true }).check();
  await editor.getByRole("tab", { name: "Colori", exact: true }).click();
  await editor
    .getByRole("textbox", { name: "Codice del tema", exact: true })
    .fill("invalid");
  await editor
    .getByRole("button", { name: "Applica codice", exact: true })
    .click();
  const invalidThemeNotice = page.locator(".forgia-notification").filter({
    hasText: "Inserisci quattro colori esadecimali separati da virgole.",
  });
  await invalidThemeNotice
    .getByText("Inserisci quattro colori esadecimali separati da virgole.", {
      exact: true,
    })
    .waitFor();
  await invalidThemeNotice.locator('[data-slot="close"]').click();
  await editor.getByRole("button", { name: "Cielo", exact: true }).click();
  await editor
    .getByRole("textbox", { name: "Codice del tema", exact: true })
    .fill("#1a0f2d,#1c1c1c,#6b16ed,#ffffff");
  await editor
    .getByRole("button", { name: "Applica codice", exact: true })
    .click();
  await page.screenshot({
    path: ".data/test-artifacts/custom-theme-editor.png",
    fullPage: true,
    animations: "disabled",
  });
  await editor.getByRole("button", { name: "Salva tema", exact: true }).click();
  await editor.waitFor({ state: "hidden" });
  await page.locator('html[data-palette="custom"]').waitFor();
  await openEditor();
  await editor
    .getByRole("textbox", { name: "Codice del tema", exact: true })
    .fill("invalid");
  await editor
    .getByRole("button", { name: "Applica codice", exact: true })
    .click();
  const themeNotice = page
    .locator(".forgia-notification")
    .filter({
      hasText: "Inserisci quattro colori esadecimali separati da virgole.",
    })
    .last();
  await themeNotice.waitFor();
  assert.equal(
    await themeNotice.evaluate((element) => {
      const probe = document.createElement("div");
      probe.style.backgroundColor = "var(--forgia-panel)";
      probe.style.color = "var(--forgia-danger)";
      document.body.append(probe);
      const icon = element.querySelector('[data-slot="icon"]')!;
      const matches =
        getComputedStyle(element).backgroundColor ===
          getComputedStyle(probe).backgroundColor &&
        getComputedStyle(icon).color === getComputedStyle(probe).color;
      probe.remove();
      return matches;
    }),
    true,
    "An error notification follows the custom palette",
  );
  await page.locator(".forgia-notification button").evaluateAll((buttons) => {
    for (const button of buttons) {
      if (button instanceof HTMLElement) button.click();
    }
  });
  await page
    .locator(".forgia-notification")
    .first()
    .waitFor({ state: "hidden" })
    .catch(() => undefined);
  await editor.getByRole("button", { name: "Annulla", exact: true }).click();
  await editor.waitFor({ state: "hidden" });
  await page.reload();
  await page.locator('html[data-palette="custom"]').waitFor();
  assert.equal(
    await page.locator("html").getAttribute("data-density"),
    "standard",
  );
  assert.equal(
    await page.evaluate(() => getComputedStyle(document.body).fontSize),
    "14px",
  );
  assert.equal(
    await page.evaluate(() =>
      getComputedStyle(document.documentElement)
        .getPropertyValue("--forgia-sidebar")
        .trim(),
    ),
    "#1a0f2d",
  );
  const selectorColors = await page
    .locator("header")
    .getByRole("button", { name: "Cambia organizzazione", exact: true })
    .evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        text: style.color,
        background: getComputedStyle(document.documentElement)
          .getPropertyValue("--forgia-bg")
          .trim(),
      };
    });
  const hex = (rgb: string) =>
    "#" +
    (rgb.match(/\d+/g) || [])
      .slice(0, 3)
      .map((v) => Number(v).toString(16).padStart(2, "0"))
      .join("");
  assert.ok(
    contrast(hex(selectorColors.text), selectorColors.background) >= 4.5,
    "The company selector must stay readable on mixed light/dark themes",
  );
  await page.screenshot({
    path: ".data/test-artifacts/custom-theme-applied.png",
    fullPage: true,
  });
  await select("Lingua", "English");
  await page.getByRole("heading", { name: "Profile", exact: true }).waitFor();

  assert.equal(await page.locator("html").getAttribute("lang"), "en");
  assert.equal(await page.title(), "Profile · ForgIA");
  await page.reload();

  assert.equal(
    await page.locator("html").getAttribute("data-palette"),
    "custom",
  );
  assert.equal(await page.locator("html").getAttribute("lang"), "en");
  await page.screenshot({
    path: ".data/test-artifacts/preferences-en-custom.png",
    fullPage: true,
    animations: "disabled",
  });
  // A second user's browser retains its own language and color choice.
  await member.goto(base + "/profile");
  await member.getByRole("heading", { name: "Profilo", exact: true }).waitFor();
  assert.equal(
    await member.locator("html").getAttribute("data-palette"),
    "mint",
  );
  await changeLanguage(member, "English");
  await member.getByRole("heading", { name: "Profile", exact: true }).waitFor();
  await setColorMode(member, "dark");
  await member.locator("html.dark").waitFor();
  assert.ok(
    await member.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await member
    .getByRole("button", { name: "Account menu", exact: true })
    .click();
  await member
    .getByRole("menuitem", { name: /^(Aspetto|Appearance)$/, exact: true })
    .click();
  const mobileEditor = member.getByRole("dialog", {
    name: "Appearance",
    exact: true,
  });
  await mobileEditor
    .getByRole("button", { name: "Foresta", exact: true })
    .click();
  await member.screenshot({
    path: ".data/test-artifacts/appearance-mobile-dark.png",
    fullPage: true,
    animations: "disabled",
  });
  await mobileEditor
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await mobileEditor.waitFor({ state: "hidden" });
  await member.screenshot({
    path: ".data/test-artifacts/preferences-en-mobile-dark.png",
    fullPage: true,
    animations: "disabled",
  });
  await setColorMode(member, "light");
  await member.locator("html.light").waitFor();
  await changeLanguage(member, "Italiano");
  // User-entered values stay unchanged after switching languages with an open form.
  await page.goto(base + "/clients");
  await page.getByRole("button", { name: "New client", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByLabel("Name", { exact: true })
    .fill("Cliente non tradotto");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Create client", exact: true })
    .click();
  await page.waitForURL(/\/clients\/[a-f0-9-]+$/);
  const id = new URL(page.url()).pathname.split("/").at(-1)!;
  await page
    .getByRole("heading", { name: "Overview", exact: true, level: 1 })
    .waitFor();
  assert.equal(
    await page
      .getByRole("navigation", { name: "Main navigation", exact: true })
      .getByRole("link", { name: "Permissions", exact: true })
      .count(),
    0,
  );
  await page.getByRole("button", { name: "Edit details", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByLabel("Description", { exact: true })
    .fill("Bozza non salvata");
  assert.equal(
    await page
      .getByRole("dialog")
      .getByLabel("Description", { exact: true })
      .inputValue(),
    "Bozza non salvata",
  );
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  // Raw API errors must also follow the requesting browser, independently per request.
  const [english, italian] = await Promise.all([
    page.context().request.get(base + "/api/projects/not-a-uuid"),
    member.context().request.get(base + "/api/projects/not-a-uuid"),
  ]);
  assert.equal(english.status(), 404);
  assert.equal(italian.status(), 403);
  assert.match(await english.text(), /Project not found/);
  assert.match(
    await italian.text(),
    /Il tuo ruolo non consente questa operazione/,
  );
  const publicContext = await page
    .context()
    .browser()!
    .newContext({ hasTouch: true, isMobile: true });
  await diagnostics.attach(publicContext);
  try {
    const login = await publicContext.newPage();
    await login.setViewportSize({ width: 320, height: 844 });
    await publicContext.addCookies([
      { name: "forgia-density", value: "invalid", url: base },
    ]);
    const response = await login.goto(base + "/login");
    assert.ok((await response!.text()).includes('data-density="compact"'));
    assert.equal(
      await login.locator("html").getAttribute("data-density"),
      "compact",
    );
    const emailField = login.getByLabel("Email", { exact: true });
    assert.ok((await emailField.boundingBox())!.height >= 44);
    assert.ok(
      await emailField.evaluate(
        (element) => parseFloat(getComputedStyle(element).fontSize) >= 16,
      ),
    );
    await emailField.fill("draft@example.test");
    const passwordField = login.getByLabel("Password", { exact: true });
    await passwordField.fill("Visibility fixture only!");
    assert.equal(await passwordField.getAttribute("type"), "password");
    const reveal = login.getByRole("button", {
      name: "Mostra contenuto",
      exact: true,
    });
    await reveal.focus();
    await login.keyboard.press("Enter");
    assert.equal(await passwordField.getAttribute("type"), "text");
    assert.equal(await passwordField.inputValue(), "Visibility fixture only!");
    assert.ok(
      await login
        .getByRole("button", { name: "Nascondi contenuto", exact: true })
        .evaluate((el) => el === document.activeElement),
    );
    assert.equal(
      new URL(login.url()).pathname,
      "/login",
      "Reveal does not submit the form",
    );
    await login.keyboard.press("Space");
    assert.equal(await passwordField.getAttribute("type"), "password");
    await passwordField.fill("");

    assert.ok(
      await login.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await login.getByRole("button", { name: "Lingua", exact: true }).click();
    await login.getByRole("option", { name: "English", exact: true }).click();
    await login
      .getByRole("heading", { name: "Sign in", exact: true })
      .waitFor();
    assert.equal(
      await login.getByLabel("Email", { exact: true }).inputValue(),
      "draft@example.test",
    );
  } finally {
    await flushBrowserCoverage(publicContext);
    await publicContext.close();
  }
  await page.goto(base + "/profile");
  await select("Language", "Italiano");
  // Old standard-palette cookies are no longer offered or applied.
  await page
    .context()
    .addCookies([{ name: "forgia-palette", value: "blue", url: base }]);
  await page.reload();
  assert.equal(await page.locator("html").getAttribute("data-palette"), "mint");
  await page.getByRole("heading", { name: "Profilo", exact: true }).waitFor();
  await page
    .locator("main section")
    .first()
    .evaluate((element) => {
      (element as HTMLElement).dataset.continuity = "density";
    });
  for (const [label, value, pixels] of [
    ["Confortevole", "large", "16px"],
    ["Compatta", "compact", "13px"],
  ] as const) {
    await openEditor();
    await editor.getByRole("tab", { name: "Dimensioni", exact: true }).click();
    await editor.getByRole("radio", { name: label, exact: true }).check();
    await editor
      .getByRole("button", { name: "Salva tema", exact: true })
      .click();
    await editor.waitFor({ state: "hidden" });
    await page.locator(`html[data-density="${value}"]`).waitFor();
    assert.equal(
      await page.evaluate(() => getComputedStyle(document.body).fontSize),
      pixels,
    );
    assert.equal(
      await page
        .locator("main section")
        .first()
        .getAttribute("data-continuity"),
      "density",
    );
  }
  assert.equal(await page.locator("html").getAttribute("data-palette"), "mint");
  // Clean up only the test client.
  const request = page.context().request,
    headers = { Origin: base };
  for (const action of ["delete", "purge"]) {
    const value = await (await request.get(`${base}/api/clients/${id}`)).json();
    assert.equal(
      (
        await request.post(`${base}/api/clients/${id}/${action}`, {
          headers,
          data: { revision: value.revision },
        })
      ).status(),
      200,
    );
  }
  await page.goto(base + "/users");
  await page.getByRole("heading", { name: "Utenti", exact: true }).waitFor();
}

async function changeLanguage(page: Page, option: string) {
  await page
    .getByRole("button", { name: /^(Menu account|Account menu)$/ })
    .click();
  await page
    .getByRole("menuitem", { name: /^(Aspetto|Appearance)$/, exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: /^(Aspetto|Appearance)$/,
    exact: true,
  });
  await dialog.getByRole("tab", { name: /^(Lingua|Language)$/ }).click();
  await dialog.getByRole("button", { name: /^(Lingua|Language)$/ }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
  await page
    .getByRole("option", { name: option, exact: true })
    .waitFor({ state: "hidden" });
  await dialog.getByRole("button", { name: /^(Annulla|Cancel)$/ }).click();
  await dialog.waitFor({ state: "hidden" });
}
