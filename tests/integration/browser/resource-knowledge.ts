import assert from "node:assert/strict";
import {
  expect,
  type Page,
  type Locator,
  type APIRequestContext,
} from "@playwright/test";
import {
  button,
  dialog,
  read,
  submit,
  headers,
  expectStatus,
} from "./resource-actions";

const source = "Rules\n\nBold and Italic\n\nOne\nTwo\n\nCode\n\nQuote\n\nGuide";
const markdown =
  "## Rules\n\n**Bold** and *Italic*\n\n- One\n- Two\n\n`Code`\n\n> Quote\n\n[Guide](https://example.test/guide)";

async function preview(root: Locator) {
  await expect(
    root.getByRole("heading", { name: "Rules", level: 2 }),
  ).toBeVisible();
  for (const [tag, text] of [
    ["strong", "Bold"],
    ["em", "Italic"],
    ["code", "Code"],
    ["blockquote", "Quote"],
  ] as const)
    await expect(root.locator(tag)).toHaveText(text);
  await expect(root.locator("li")).toHaveText(["One", "Two"]);
  const link = root.getByRole("link", { name: "Guide" });
  await expect(link).toHaveAttribute("href", "https://example.test/guide");
  await expect(link).toHaveAttribute("rel", /noopener/);
}

async function importAndFormat(page: Page, editor: Locator) {
  const content = editor.locator("textarea");
  const title = editor.locator("input[name=title]");
  const choose = async (name: string, text: string) => {
    const file = page.waitForEvent("filechooser");
    await button(editor, "Importa file").click();
    await (
      await file
    ).setFiles({
      name,
      buffer: Buffer.from(text),
      mimeType: name.endsWith(".md")
        ? "text/markdown"
        : "application/octet-stream",
    });
  };
  await choose("Handbook.md", source);
  await expect(title).toHaveValue("Handbook");
  await expect(content).toHaveValue(source);
  for (const [name, text, message] of [
    ["invalid.bin", "data", /Formato non supportato/],
    ["empty.txt", "  ", /file selezionato è vuoto/],
    ["large.md", "è".repeat(32769), /supera il limite di 64 KiB/],
  ] as const) {
    await choose(name, text);
    const notice = page
      .locator(".forgia-notification")
      .filter({ hasText: message });
    await expect(notice).toBeVisible();
    await notice
      .getByRole("button", { name: /Chiudi|Close/, includeHidden: true })
      .click();
    await expect(content).toHaveValue(source);
  }
  const drop = await page.evaluateHandle((value) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([value], "second.txt", { type: "text/plain" }));
    return transfer;
  }, "New text");
  await content.dispatchEvent("drop", { dataTransfer: drop });
  await drop.dispose();
  await expect(content).toHaveValue("New text");
  await expect(title).toHaveValue("Handbook");
  await choose("Handbook.md", source);
  await expect(content).toHaveValue(source);
  await button(editor, "Espandi a schermo intero").click();
  await expect(content).toHaveAttribute("rows", "22");
  for (const [label, word] of [
    ["Titolo", "Rules"],
    ["Grassetto", "Bold"],
    ["Corsivo", "Italic"],
    ["Elenco puntato", "One\nTwo"],
    ["Codice", "Code"],
    ["Citazione", "Quote"],
    ["Collegamento", "Guide"],
  ] as const) {
    await content.evaluate((el: HTMLTextAreaElement, value) => {
      const i = el.value.indexOf(value);
      if (i < 0) throw Error("Selection not found");
      el.focus();
      el.setSelectionRange(i, i + value.length);
    }, word);
    await button(editor, label).click();
  }
  await page.keyboard.insertText("https://example.test/guide");
  await expect(content).toHaveValue(markdown);
  await editor.getByRole("tab", { name: "Anteprima" }).click();
  await preview(editor);
  await editor.getByRole("tab", { name: "Scrivi" }).click();
  await button(editor, "Riduci editor").click();
  await expect(content).toHaveValue(markdown);
}

export async function verifyKnowledge(
  page: Page,
  member: APIRequestContext,
  endpoint: string,
  url: string,
) {
  const org = endpoint === "/api/admin/knowledge";
  const api = page.request;
  await page.goto(url);
  await button(page, "Aggiungi documento").click();
  const editor = dialog(page, "Nuovo documento");
  if (org) await importAndFormat(page, editor);
  else {
    await editor.locator("input[name=title]").fill("Handbook");
    await editor.locator("textarea").fill(markdown);
  }
  await editor.getByLabel("Categoria", { exact: true }).click();
  await page.getByRole("option", { name: "Decisioni", exact: true }).click();
  await submit(page, button(editor, "Crea documento"), "POST", endpoint, 201);
  await expect(editor).toHaveCount(0);
  await page.reload();
  const row = page.getByRole("row").filter({ hasText: "Handbook" });
  await expect(row).toContainText("Decisioni");
  const list = () => read(api, endpoint);
  const visible = () => read(member, org ? "/api/knowledge" : endpoint);
  const { items, enabledCount, totalBytes } = await list();
  assert.equal(items.length, 1);
  assert.equal(enabledCount, 1);
  assert.equal(totalBytes, Buffer.byteLength(markdown));
  const item = items[0];
  assert.equal(item.content, markdown);
  assert.equal(item.category, "decisions");
  const view = await visible();
  assert.equal(view.canManage, false);
  assert.equal(view.items[0].id, item.id);
  const target = endpoint + "/" + item.id;
  await expectStatus(
    await member.patch(target, { headers, data: { enabled: false } }),
    403,
  );
  await expectStatus(await member.delete(target, { headers }), 403);
  await button(row, "Visualizza documento").click();
  await preview(dialog(page, "Handbook"));
  await page.keyboard.press("Escape");
  await expect(dialog(page, "Handbook")).toHaveCount(0);
  const edit = dialog(page, "Modifica documento");
  for (const enabled of [false, true]) {
    await button(row, "Modifica documento").click();
    await edit
      .locator("textarea")
      .fill(enabled ? "Published again" : "Draft only");
    await edit.getByRole("checkbox").click();
    await submit(page, button(edit, "Salva modifiche"), "PATCH", target);
    await expect(edit).toHaveCount(0);
    await page.reload();
    await expect(row).toContainText(enabled ? "Attivo" : "Disattivato");
    const docs = await list();
    assert.equal(docs.enabledCount, Number(enabled));
    assert.equal(
      docs.items[0].content,
      enabled ? "Published again" : "Draft only",
    );
    const memberView = await visible();
    assert.equal(memberView.enabledCount, Number(enabled));
    if (org && !enabled) assert.deepEqual(memberView.items, []);
    if (enabled) assert.equal(memberView.items[0].content, "Published again");
  }
  const confirm = dialog(page, "Elimina documento knowledge");
  await button(row, "Elimina documento").click();
  await button(confirm, "Annulla").click();
  assert.equal((await list()).items[0].id, item.id);
  await button(row, "Elimina documento").click();
  await expect(button(confirm, "Elimina")).toBeDisabled();
  await confirm.getByLabel("Per confermare, inserisci:").fill("ELIMINA");
  await submit(page, button(confirm, "Elimina"), "DELETE", target);
  await expect(confirm).toHaveCount(0);
  await page.reload();
  await expect(button(page, "Aggiungi documento")).toBeVisible();
  await expect(row).toHaveCount(0);
  assert.deepEqual((await list()).items, []);
  assert.deepEqual((await visible()).items, []);
}
