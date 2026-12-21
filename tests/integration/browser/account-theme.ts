import assert from "node:assert/strict";
import { expect, type Page } from "@playwright/test";
import { button, dialog } from "./resource-actions";

export async function verifyTheme(page: Page) {
  await page.goto("/profile");
  await page.bringToFront();
  const editor = dialog(page, "Aspetto");
  const open = async () => {
    await button(page, "Menu account").press("Enter");
    await page
      .getByRole("menuitem", { name: "Aspetto", exact: true })
      .press("Enter");
    await expect(editor).toBeVisible();
  };
  const code = editor.getByRole("textbox", {
    name: "Codice del tema",
    exact: true,
  });
  const copy = button(editor, "Copia codice del tema");
  const fields = ["Sidebar", "Selezione", "Accento", "Sfondo"];
  const values = ["#133759", "#a2ddff", "#af2062", "#f1f3f5"];
  const draft = values.join(",");
  const primary = () =>
    page.evaluate(() =>
      getComputedStyle(document.documentElement)
        .getPropertyValue("--forgia-primary")
        .trim(),
    );
  await open();
  const original = await code.inputValue();
  const accent = await primary();
  for (const [i, label] of fields.entries()) {
    const picker = editor.getByLabel("Colore " + label, { exact: true });
    const input = editor.getByLabel("Codice colore " + label, { exact: true });
    await picker.fill(values[i]!);
    await expect(input).toHaveValue(values[i]!);
    await input.fill("#11BB66");
    await expect(picker).toHaveValue("#11bb66");
    await input.fill(values[i]!);
  }
  await expect(code).toHaveValue(draft);
  await expect(editor.getByLabel("Anteprima del tema")).toHaveCSS(
    "--forgia-primary",
    values[2]!,
  );
  assert.equal(await primary(), accent);
  await copy.press("Enter");
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(draft);
  const color = editor.getByLabel("Codice colore Accento", { exact: true });
  await color.fill("#123");
  await expect(copy).toBeDisabled();
  await button(editor, "Salva tema").click();
  await expect(editor).toBeVisible();
  await button(editor, "Genera palette casuale").press("Enter");
  await expect(code).toHaveValue(/^#[a-f0-9]{6}(,#[a-f0-9]{6}){3}$/);
  assert.notEqual(await code.inputValue(), draft);
  for (const [i, label] of fields.entries())
    await expect(
      editor.getByLabel("Colore " + label, { exact: true }),
    ).toHaveValue((await code.inputValue()).split(",")[i]!);
  await button(editor, "Annulla").press("Enter");
  await expect(editor).toHaveCount(0);
  await page.reload();
  await open();
  await expect(code).toHaveValue(original);
  assert.equal(await primary(), accent);
  await code.fill("");
  await code.press("Control+v");
  await expect(code).toHaveValue(draft);
  await button(editor, "Applica codice").press("Space");
  await expect(color).toHaveValue(values[2]!);
  await button(editor, "Salva tema").press("Enter");
  await expect(editor).toHaveCount(0);
  await page.reload();
  await expect.poll(primary).toBe(values[2]);
  await open();
  await expect(code).toHaveValue(draft);
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
}
