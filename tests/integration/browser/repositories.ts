import assert from "node:assert/strict";
import { expect, type Page } from "@playwright/test";
import { setColorMode } from "../../support/color-mode";
export async function verifyRepositoriesBrowser(
  page: Page,
  base: string,
  id: string,
) {
  await page
    .locator("aside")
    .getByRole("link", { name: "Repository", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Collega repository", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nome", { exact: true }).fill("Repository browser");
  await dialog
    .getByLabel("URL Git HTTPS", { exact: true })
    .fill("https://git-fixture:9443/public.git");
  assert.equal(
    await dialog
      .getByLabel("URL Git HTTPS", { exact: true })
      .getAttribute("type"),
    "password",
  );
  await dialog
    .getByRole("button", { name: "Verifica accesso", exact: true })
    .click();
  await page
    .locator(".forgia-notification")
    .getByText("Accesso verificato.", { exact: true })
    .waitFor();
  await dialog
    .getByRole("button", { name: "Branch di riferimento", exact: true })
    .click();
  await page.getByRole("option", { name: "develop", exact: true }).click();
  await dialog
    .getByLabel("URL Git HTTPS", { exact: true })
    .fill("https://git-fixture:9443/clone-fails.git");
  await dialog
    .getByRole("button", { name: "Collega repository", exact: true })
    .click();
  await page
    .locator(".forgia-notification")
    .getByText(
      "Impossibile accedere al repository. Controlla URL, credenziali e connessione.",
      { exact: true },
    )
    .waitFor();
  assert.equal(await dialog.isVisible(), true);
  assert.equal(
    await dialog.getByLabel("Nome", { exact: true }).inputValue(),
    "Repository browser",
  );
  await dialog
    .getByLabel("URL Git HTTPS", { exact: true })
    .fill("https://git-fixture:9443/public.git");
  await dialog
    .getByRole("button", { name: "Collega repository", exact: true })
    .click();
  await dialog.waitFor({ state: "hidden" });
  const table = page.getByRole("table", {
    name: "Repository del progetto",
    exact: true,
  });
  await table.getByText("Repository browser", { exact: true }).waitFor();
  await table.getByText("develop", { exact: true }).waitFor();
  const connected = (
    await (
      await page
        .context()
        .request.get(`${base}/api/projects/${id}/repositories`)
    ).json()
  ).items[0];
  assert.ok(connected.syncedAt);
  assert.match(connected.headOid, /^[a-f0-9]{40,64}$/);
  await page
    .getByRole("button", { name: "Esclusioni AI", exact: true })
    .click();
  await dialog
    .getByLabel("Esclusioni aggiuntive del repository", { exact: true })
    .fill("browser-private/");
  await expect(
    dialog.getByText("Protezioni predefinite di ForgIA, sempre attive.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    dialog.getByText("Organizzazione", { exact: true }),
  ).toBeVisible();
  const repoExclusionsSaved = page.waitForResponse(
    (response) =>
      response.url().includes(`/repositories/${connected.id}/ai-exclusions`) &&
      response.request().method() === "PUT" &&
      response.status() === 200,
  );
  await dialog
    .getByRole("button", { name: "Salva modifiche", exact: true })
    .click();
  await repoExclusionsSaved;
  await expect(
    dialog.getByRole("button", { name: "Salva modifiche", exact: true }),
  ).toBeDisabled();
  assert.deepEqual(
    (
      await (
        await page
          .context()
          .request.get(
            `${base}/api/projects/${id}/repositories/${connected.id}/ai-exclusions`,
          )
      ).json()
    ).rules,
    ["browser-private/"],
  );
  await dialog.getByRole("button", { name: "Chiudi", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await page
    .getByRole("button", {
      name: "Sincronizza repository Repository browser",
      exact: true,
    })
    .click();
  await page
    .getByText("La copia locale è già aggiornata.", { exact: true })
    .waitFor();
  await page
    .getByRole("button", {
      name: "Sincronizza repository Repository browser",
      exact: true,
    })
    .click();
  await page
    .getByText("La copia locale è già aggiornata.", { exact: true })
    .waitFor();
  await setColorMode(page, "dark");
  await page.screenshot({
    path: ".data/test-artifacts/repository-dark.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "Modifica", exact: true }).click();
  await dialog
    .getByLabel("URL Git HTTPS", { exact: true })
    .fill("https://git-fixture:9443/private.git");
  await dialog.getByRole("button", { name: "Visibilità", exact: true }).click();
  await page.getByRole("option", { name: "Privato", exact: true }).click();
  await dialog
    .getByRole("button", { name: "Credenziale", exact: true })
    .click();
  await page
    .getByRole("option", { name: "Salva credenziale cifrata", exact: true })
    .click();
  await dialog
    .getByLabel("Token Git", { exact: true })
    .fill("fixture-git-token");
  await dialog
    .getByRole("button", { name: "Salva modifiche", exact: true })
    .click();
  await dialog.waitFor({ state: "hidden" });
  await table.getByText("Salvata", { exact: true }).waitFor();
  await page
    .getByRole("button", {
      name: "Sincronizza repository Repository browser",
      exact: true,
    })
    .click();
  await page
    .getByText("La copia locale è già aggiornata.", { exact: true })
    .waitFor();
  const rows = (
    await (
      await page
        .context()
        .request.get(`${base}/api/projects/${id}/repositories`)
    ).json()
  ).items;
  assert.equal(rows[0].hasCredential, true);
  assert.ok(!JSON.stringify(rows).includes("fixture-git-token"));
  assert.ok(
    !JSON.stringify(
      await page.evaluate(() => Object.entries(localStorage)),
    ).includes("fixture-git-token"),
  );
  await page.setViewportSize({ width: 320, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: ".data/test-artifacts/repository-mobile-dark.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 1440, height: 1050 });
  await setColorMode(page, "light");
  await page.screenshot({
    path: ".data/test-artifacts/repository-light.png",
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Rimuovi credenziale salvata", exact: true })
    .click();
  await dialog
    .getByRole("textbox", { name: "Per confermare, inserisci:" })
    .fill("RIMUOVI");
  await dialog.getByRole("button", { name: "Conferma", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await table.getByText("Token a ogni operazione", { exact: true }).waitFor();
  await page
    .getByRole("button", {
      name: "Sincronizza repository Repository browser",
      exact: true,
    })
    .click();
  await dialog
    .getByLabel("Token Git", { exact: true })
    .fill("invalid-fixture-token");
  await dialog
    .getByRole("button", { name: "Sincronizza da Git", exact: true })
    .click();
  await page
    .locator(".forgia-notification")
    .getByText(
      "Il server Git ha rifiutato l’autenticazione. Controlla token, scadenza e autorizzazioni sul repository.",
      { exact: true },
    )
    .waitFor();
  assert.equal(
    await dialog.getByLabel("Token Git", { exact: true }).inputValue(),
    "",
  );
  await dialog
    .getByLabel("Token Git", { exact: true })
    .fill("fixture-git-token");
  await dialog
    .getByRole("button", { name: "Sincronizza da Git", exact: true })
    .click();
  await dialog.waitFor({ state: "hidden" });
  await page
    .getByText("La copia locale è già aggiornata.", { exact: true })
    .waitFor();
  await page
    .getByRole("button", { name: "Scollega repository", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "Conferma", exact: true }),
  ).toBeDisabled();
  await dialog
    .getByRole("textbox", { name: "Per confermare, inserisci:" })
    .fill("SCOLLEGA");
  await dialog.getByRole("button", { name: "Conferma", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await table.getByText("Nessun dato", { exact: true }).waitFor();
  await page.goto(`${base}/settings#ai-exclusions`);
  await expect(
    page.getByRole("heading", { name: "Esclusioni AI", exact: true }),
  ).toBeVisible();
  const orgRules = page.getByLabel("Regole dell’organizzazione", {
    exact: true,
  });
  await orgRules.fill("organization-private/");
  await page
    .getByRole("button", { name: "Salva modifiche", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Salva modifiche", exact: true }),
  ).toBeDisabled();
  await page.reload();
  await expect(orgRules).toHaveValue("organization-private/");
  await orgRules.fill("");
  await page
    .getByRole("button", { name: "Salva modifiche", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Salva modifiche", exact: true }),
  ).toBeDisabled();
  await page.goto(`${base}/projects/${id}#repository`);
}
