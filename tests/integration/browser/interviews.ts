import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import sharp from "sharp";
import assert from "node:assert/strict";
import { expect, type Page, type Route } from "@playwright/test";
import { setColorMode } from "../../support/color-mode";
export async function verifyInterviewsBrowser(page: Page, base: string) {
  const api = page.context().request,
    headers = { Origin: base };
  const json = async (response: Awaited<ReturnType<typeof api.post>>) => {
    assert.ok(response.ok(), await response.text());
    return response.json();
  };
  let approved = false,
    pendingId = "";
  const loginRoute = async (route: Route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.continue();
    const input = request.postDataJSON();
    if (input.action === "start") {
      const result = await route.fetch(),
        data = await result.json();
      pendingId = data.id;
      return route.fulfill({
        response: result,
        json: {
          ...data,
          code: "TEST-1234",
          url: "https://example.test/authorize",
        },
      });
    }
    if (input.action === "poll" && input.id === pendingId && !approved)
      return route.fulfill({
        json: {
          id: pendingId,
          state: "pending",
          code: "TEST-1234",
          url: "https://example.test/authorize",
        },
      });
    return route.continue();
  };
  await page.route("**/api/ai", loginRoute);
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  await page.goto(base + "/integrations");
  const aiSection = page.getByRole("table", {
    name: "Integrazioni",
    exact: true,
  });
  await page
    .getByRole("button", { name: "Aggiungi integrazione", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "GPT / OpenAI", exact: true })
    .click();
  const modelDialog = page.getByRole("dialog", {
    name: "Scegli modello",
    exact: true,
  });
  // Reconnecting may retain an already configured model from this user's earlier API scenarios.
  const choose = aiSection.getByRole("button", {
    name: "Scegli modello",
    exact: true,
  });
  const loginDialog = page.getByRole("dialog", {
    name: "GPT / OpenAI",
    exact: true,
  });
  await loginDialog.waitFor();
  await expect(
    loginDialog.getByText("TEST-1234", { exact: true }),
  ).toBeVisible();
  const copy = loginDialog.getByRole("button", {
    name: "Copia codice di accesso",
    exact: true,
  });
  await copy.focus();
  await page.keyboard.press("Enter");
  await expect(
    loginDialog.getByText("Codice copiato.", { exact: true }),
  ).toBeVisible();
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    "TEST-1234",
  );
  await page.evaluate(
    `Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:()=>Promise.reject(new Error("fixture clipboard denied"))}})`,
  );
  await copy.click();
  await expect(
    loginDialog.getByText("Seleziona il codice e copialo manualmente.", {
      exact: true,
    }),
  ).toBeVisible();
  await page.evaluate(() => Reflect.deleteProperty(navigator, "clipboard"));
  await copy.click();
  await expect(
    loginDialog.getByRole("link", { name: "Apri ChatGPT", exact: true }),
  ).toHaveAttribute("target", "_blank");
  for (const mode of ["light", "dark"] as const) {
    await setColorMode(page, mode);
    await page.setViewportSize({
      width: mode === "dark" ? 390 : 1440,
      height: 1000,
    });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await page.screenshot({
      path: `.data/test-artifacts/ai-login-${mode}.png`,
      fullPage: true,
    });
  }
  await loginDialog
    .getByRole("button", { name: "Annulla", exact: true })
    .focus();
  await page.keyboard.press("Enter");
  await expect(loginDialog).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setColorMode(page, "light");
  await page
    .getByRole("button", { name: "Aggiungi integrazione", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "GPT / OpenAI", exact: true })
    .click();
  await loginDialog.waitFor();
  approved = true;
  await expect(loginDialog).toHaveCount(0, { timeout: 10000 });
  await page.unroute("**/api/ai", loginRoute);
  if ((await modelDialog.count()) === 0) await choose.click();
  await modelDialog.getByLabel("Modello", { exact: true }).click();
  await page
    .getByRole("option", { name: "Fixture model", exact: true })
    .click();
  await modelDialog
    .getByRole("checkbox", { name: "Modello predefinito", exact: true })
    .check();
  await modelDialog.getByRole("button", { name: "Salva", exact: true }).click();
  await expect(modelDialog).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "Account AI personali", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Collega account AI", exact: true }),
  ).toHaveCount(0);
  const chatGptRow = aiSection.getByRole("row").filter({ hasText: "ChatGPT" });
  await expect(chatGptRow).toContainText("AI");
  await expect(chatGptRow).toContainText("Fixture model");
  await expect(chatGptRow).toContainText("Modello predefinito");
  await page
    .getByRole("searchbox", { name: "Cerca integrazioni", exact: true })
    .fill("ChatGPT");
  await expect(aiSection.locator("tbody").getByRole("row")).toHaveCount(1);
  for (const mode of ["light", "dark"] as const) {
    await setColorMode(page, mode);
    await page.setViewportSize({
      width: mode === "dark" ? 390 : 1440,
      height: 1000,
    });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: `.data/test-artifacts/ai-integrations-${mode}.png`,
      fullPage: true,
    });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setColorMode(page, "light");
  const client = await json(
    await api.post(base + "/api/clients", {
      headers,
      data: { name: "Interview browser", description: "" },
    }),
  );
  const project = await json(
    await api.post(base + "/api/projects", {
      headers,
      data: { clientId: client.id, name: "Interview browser", description: "" },
    }),
  );
  const root = base + `/api/projects/${project.id}`;
  const system = await json(
    await api.post(base + "/api/ticketing/systems", {
      headers,
      data: {
        name: "Interview browser",
        provider: "redmine",
        url: "https://git-fixture:9443/redmine/interviews/browser",
      },
    }),
  );
  await json(
    await api.post(base + `/api/ticketing/systems/${system.id}`, {
      headers,
      data: { action: "credential", key: "fixture-redmine-admin" },
    }),
  );
  await json(
    await api.post(root + "/ticketing", {
      headers,
      data: { systemId: system.id, externalProject: "7" },
    }),
  );
  await json(
    await api.post(root + "/repositories", {
      headers,
      data: {
        name: "Interview browser code",
        url: "https://git-fixture:9443/interview-browser.git",
        visibility: "public",
        username: "",
        token: "",
        credentialMode: "temporary",
        referenceBranch: "main",
      },
    }),
  );
  const otherSystem = await json(
    await api.post(base + "/api/ticketing/systems", {
      headers,
      data: {
        name: "Interview second system",
        provider: "redmine",
        url: "https://git-fixture:9443/redmine/interviews/browser-second",
      },
    }),
  );
  await json(
    await api.post(base + `/api/ticketing/systems/${otherSystem.id}`, {
      headers,
      data: { action: "credential", key: "fixture-redmine-admin" },
    }),
  );
  await json(
    await api.post(root + "/ticketing", {
      headers,
      data: { systemId: otherSystem.id, externalProject: "7" },
    }),
  );
  const manualModel = async (route: Route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.items.push({
      provider: "openai-compatible",
      instanceId: "00000000-0000-4000-8000-000000000033",
      model: "fixture-manual",
      models: [],
      revision: 1,
      isDefault: false,
    });
    await route.fulfill({ response, json: data });
  };
  await page.route("**/api/ai", manualModel);
  await page.goto(base + `/projects/${project.id}#ticket`);
  const group = page.getByRole("region", {
    name: "Ticket di Interview browser",
    exact: true,
  });
  const otherGroup = page.getByRole("region", {
    name: "Ticket di Interview second system",
    exact: true,
  });
  const systemsTabs = page.locator('[aria-label="Sistemi di ticketing"]');
  await systemsTabs.getByRole("tab", { name: /^Interview browser/ }).click();
  await expect(
    systemsTabs.getByRole("tab", { name: /^Interview browser/ }),
  ).toHaveAttribute("aria-selected", "true");
  await systemsTabs
    .getByRole("tab", { name: /^Interview second system/ })
    .click();
  await expect(otherGroup).toBeVisible();
  await systemsTabs.getByRole("tab", { name: /^Interview browser/ }).click();
  await expect(group).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "Nuovo ticket con intervista",
      exact: true,
    }),
  ).toHaveCount(1);
  const headingBox = await group
    .getByRole("heading", { name: "Le mie interviste" })
    .boundingBox();
  const actionBox = await group
    .getByRole("button", { name: "Nuovo ticket con intervista" })
    .boundingBox();
  assert.ok(
    headingBox &&
      actionBox &&
      Math.abs(headingBox.y - actionBox.y) < actionBox.height,
    "L'azione resta sulla riga delle interviste",
  );
  await page
    .getByRole("button", { name: "Nuovo ticket con intervista", exact: true })
    .click();
  const modal = page.getByRole("dialog", {
    name: "Nuovo ticket con intervista",
    exact: true,
  });
  await modal
    .getByLabel("Esigenza da chiarire", { exact: true })
    .fill("Clarify browser behavior");
  await modal.locator('input[type="file"]').setInputFiles({
    name: "oversized.txt",
    mimeType: "text/plain",
    buffer: Buffer.alloc(256 * 1024 + 1, 65),
  });
  await expect(
    page
      .getByText(
        "Formato o dimensione non valida: carica immagini PNG/JPEG/WebP o file testuali (.txt, .log, .md, .json, .csv, .xml, .yaml) fino a 256 KiB.",
        { exact: true },
      )
      .first(),
  ).toBeVisible();
  await expect(modal.getByText("oversized.txt", { exact: true })).toHaveCount(
    0,
  );
  await modal.getByLabel("Modello AI", { exact: true }).click();
  await expect(
    page.getByRole("option", {
      name: "OpenAI-compatible / Ollama · fixture-manual",
      exact: true,
    }),
  ).toBeVisible();
  await page.unroute("**/api/ai", manualModel);
  await page
    .getByRole("option", { name: "ChatGPT · Alternative model", exact: true })
    .click();
  let releaseCreation!: () => void;
  let creationStarted!: () => void;
  const creationGate = new Promise<void>((resolve) => {
    releaseCreation = resolve;
  });
  const creationEntered = new Promise<void>((resolve) => {
    creationStarted = resolve;
  });
  const holdCreation = async (route: Route) => {
    if (route.request().method() === "POST") {
      creationStarted();
      await creationGate;
    }
    await route.continue();
  };
  await page.route(root + "/interviews", holdCreation);
  try {
    await modal
      .getByRole("button", { name: "Avvia intervista", exact: true })
      .click();
    await creationEntered;
    await expect(
      modal.getByRole("button", { name: "Annulla", exact: true }),
    ).toBeDisabled();
    await expect(modal.locator('[data-slot="close"]')).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(modal).toBeVisible();
    await page.mouse.click(5, 5);
    await expect(modal).toBeVisible();
  } finally {
    releaseCreation();
  }
  await modal.waitFor({ state: "hidden" });
  await page.unroute(root + "/interviews", holdCreation);
  const interviewTable = group.getByRole("table", {
    name: "Le mie interviste",
    exact: true,
  });
  const chat = page.getByRole("dialog", {
    name: "Intervista con Pi",
    exact: true,
  });
  await expect(
    chat.getByText("Richiesta iniziale: Clarify browser behavior", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Ticket", exact: true }),
  ).toHaveCount(0);
  await page.mouse.click(10, 200);
  await expect(chat).toBeVisible();
  await expect(
    chat.getByText("Quale comportamento è richiesto?", { exact: true }),
  ).toBeVisible();
  await expect(
    chat.getByLabel("La tua risposta", { exact: true }),
  ).toBeVisible();
  const additionalDetails = chat.locator("details").filter({
    hasText: "Aggiungi informazioni",
  });
  await expect(chat.getByLabel("Aggiungi informazioni")).toBeHidden();
  await additionalDetails.locator("summary").click();
  await expect(chat.getByLabel("Aggiungi informazioni")).toBeVisible();
  await additionalDetails.locator("summary").click();
  await expect(
    chat.getByRole("button", { name: "Verifica repository", exact: true }),
  ).toHaveCount(0);
  await expect(chat.getByLabel("Modello per questa intervista")).toContainText(
    "Alternative model",
  );
  await chat.getByLabel("Modello per questa intervista").click();
  await page
    .getByRole("option", { name: "ChatGPT · Fixture model", exact: true })
    .click();
  await expect(chat.getByLabel("Modello per questa intervista")).toContainText(
    "Fixture model",
  );
  for (const mode of ["light", "dark"] as const) {
    await setColorMode(page, mode);
    await page.setViewportSize({
      width: mode === "dark" ? 390 : 1440,
      height: 1000,
    });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await page.screenshot({
      path: `.data/test-artifacts/interview-chat-${mode}.png`,
      fullPage: true,
    });
  }
  const address = page.url();
  assert.ok(address.includes("interview="));
  await page.reload();
  await expect(
    page.getByText("Quale comportamento è richiesto?", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByLabel("Chiave API personale del modello", { exact: true }),
  ).toHaveCount(0);
  await page
    .getByLabel("La tua risposta", { exact: true })
    .fill("All supported browser methods");
  let releaseTurn: () => void = () => {};
  let releaseCheck: () => void = () => {};
  const heldCheck = new Promise<void>((resolve) => {
    releaseCheck = resolve;
  });
  const heldTurn = new Promise<void>((resolve) => {
    releaseTurn = resolve;
  });
  let turnInFlight = false;
  const pendingRoute = async (route: Route) => {
    const request = route.request();
    if (request.method() === "GET" && request.url().endsWith("/stream")) {
      return route.fulfill({
        status: 200,
        contentType: "text/event-stream; charset=utf-8",
        body: 'data: {"type":"stage","stage":"queued","queuePosition":2}\n\ndata: {"type":"text","delta":"Testo in streaming…"}\n\n',
      });
    }
    if (
      request.method() === "POST" &&
      request.postDataJSON()?.action === "check"
    ) {
      await heldCheck;
      return route.continue();
    }
    if (
      request.method() === "POST" &&
      request.postDataJSON()?.action === "turn"
    ) {
      turnInFlight = true;
      await heldTurn;
      return route.continue();
    }
    if (request.method() === "GET" && turnInFlight) {
      const response = await route.fetch();
      const body = await response.json();
      return route.fulfill({
        response,
        json: {
          ...body,
          state: "running",
          progress: "queued",
          queuePosition: 2,
          draftAnswer: "All supported browser methods",
          output: { ...body.output, pendingContext: false },
        },
      });
    }
    return route.continue();
  };
  await page.route("**/api/projects/*/interviews/**", pendingRoute);
  await page
    .getByRole("button", { name: "Invia risposta", exact: true })
    .click();
  await expect(chat.getByTestId("interview-progress")).toBeVisible();
  await expect(
    chat.getByLabel("La tua risposta", { exact: true }),
  ).toBeDisabled();
  releaseCheck();
  await expect(
    chat.getByText("Quale comportamento è richiesto?", { exact: true }),
  ).toBeVisible();
  await expect(
    chat.getByText("All supported browser methods", { exact: true }),
  ).toBeVisible();
  const progress = chat.getByTestId("interview-progress");
  await expect(progress).toBeVisible();
  await expect(progress).toHaveCount(1);
  await expect(progress).toContainText(
    "Tutti gli agenti AI sono occupati. Richiesta in coda (posizione 2)…",
  );
  await expect(chat.getByTestId("interview-stream")).toContainText(
    "Testo in streaming…",
  );
  const progressBox = await progress.boundingBox();
  const answerBox = await chat
    .getByText("All supported browser methods", { exact: true })
    .boundingBox();
  assert.ok(
    progressBox && answerBox && progressBox.y >= answerBox.y + answerBox.height,
  );
  const progressContentLeft = await progress.evaluate(
    (node) =>
      node.getBoundingClientRect().left +
      parseFloat(getComputedStyle(node).paddingLeft),
  );
  const timelineContentLeft = await chat
    .locator(".ds-timeline")
    .evaluate(
      (node) =>
        node.getBoundingClientRect().left +
        parseFloat(getComputedStyle(node).paddingLeft),
    );
  assert.ok(Math.abs(progressContentLeft - timelineContentLeft) < 1);
  await expect(
    chat.getByLabel("La tua risposta", { exact: true }),
  ).toBeDisabled();
  await expect(
    chat.getByText("Quale comportamento è richiesto?", { exact: true }),
  ).toHaveCount(1);
  await expect(
    chat.getByText("All supported browser methods", { exact: true }),
  ).toHaveCount(1);
  const completedTurn = page.waitForResponse((response) => {
    const request = response.request();
    return (
      request.method() === "POST" &&
      request.url().includes("/interviews/") &&
      request.postDataJSON()?.action === "turn"
    );
  });
  turnInFlight = false;
  releaseTurn();
  assert.equal((await completedTurn).status(), 200);
  await page.unroute("**/api/projects/*/interviews/**", pendingRoute);
  await page.getByLabel("Titolo proposto", { exact: true }).waitFor();
  await expect(
    chat.getByLabel("Descrizione proposta", { exact: true }),
  ).toHaveAttribute("rows", "12");
  await expect(
    chat.getByLabel("Criteri di accettazione", { exact: true }),
  ).toHaveAttribute("rows", "10");
  await expect(chat.locator(".ds-sticky-tabs")).toHaveCSS("position", "sticky");
  const originalViewport = page.viewportSize();
  await page.setViewportSize({ width: 1000, height: 500 });
  const stickyScroll = await chat
    .locator(".ds-sticky-tabs")
    .evaluate((tabs) => {
      let container = tabs.parentElement;
      while (
        container &&
        !(
          container.scrollHeight > container.clientHeight &&
          /(auto|scroll)/.test(getComputedStyle(container).overflowY)
        )
      )
        container = container.parentElement;
      if (!container) return null;
      const maximum = container.scrollHeight - container.clientHeight;
      container.scrollTop = maximum * 0.6;
      const first = tabs.getBoundingClientRect().top;
      const firstScroll = container.scrollTop;
      container.scrollTop = maximum;
      const second = tabs.getBoundingClientRect().top;
      const secondScroll = container.scrollTop;
      container.scrollTop = 0;
      return { first, second, firstScroll, secondScroll };
    });
  assert.ok(
    stickyScroll && stickyScroll.secondScroll > stickyScroll.firstScroll + 10,
  );
  assert.ok(
    Math.abs(stickyScroll.first - stickyScroll.second) < 2,
    "Interview tabs stay fixed while scrolling",
  );
  if (originalViewport) await page.setViewportSize(originalViewport);
  await page
    .getByLabel("Titolo proposto", { exact: true })
    .fill("Browser reviewed proposal");
  await expect(
    page.getByRole("button", { name: "Salva proposta", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Crea ticket", exact: true }),
  ).toBeEnabled();
  await page.getByRole("tab", { name: "Domande", exact: true }).click();
  await expect(
    page.getByText("All supported browser methods", { exact: true }),
  ).toBeVisible();
  const answerBubble = chat.getByText("All supported browser methods", {
    exact: true,
  });
  const answerTime = answerBubble
    .locator("xpath=ancestor::div[contains(@class, 'ds-timeline-answer')]")
    .locator("time");
  await expect(answerTime).toBeVisible();
  const bubbleBox = await answerBubble
    .locator("xpath=ancestor::div[contains(@class, 'ds-chat-user')]")
    .boundingBox();
  const timeBox = await answerTime.boundingBox();
  assert.ok(
    bubbleBox && timeBox && timeBox.y >= bubbleBox.y + bubbleBox.height,
  );
  assert.ok(
    Math.abs(bubbleBox.x + bubbleBox.width - (timeBox.x + timeBox.width)) < 1,
  );
  await expect(answerTime).toHaveAttribute("aria-label", /UTC$/);
  await chat.getByRole("button", { name: "Modifica risposta" }).click();
  await chat.getByLabel("Modifica risposta").fill("Revised browser methods");
  const automaticAnalysis = page.waitForResponse((response) => {
    const request = response.request();
    return (
      request.method() === "POST" &&
      request.url().includes("/interviews/") &&
      request.postDataJSON()?.action === "turn" &&
      request.postDataJSON()?.contextOnly === true
    );
  });
  await chat
    .getByRole("button", { name: "Salva modifica", exact: true })
    .click();
  assert.equal((await automaticAnalysis).status(), 200);
  await expect(chat.getByLabel("Titolo proposto")).toBeVisible();
  assert.equal(
    await chat.getByLabel("Titolo proposto").inputValue(),
    "Browser reviewed proposal",
  );
  const detailsInProposal = chat
    .locator("details")
    .filter({ hasText: "Aggiungi informazioni" });
  await expect(detailsInProposal).toBeHidden();
  await expect(chat.getByLabel("Modello per questa intervista")).toBeHidden();
  await chat.getByRole("tab", { name: "Domande", exact: true }).click();
  await expect(detailsInProposal).toBeVisible();
  const questionContent = await chat
    .getByText("Quale comportamento è richiesto?", { exact: true })
    .boundingBox();
  const detailsSummary = await detailsInProposal
    .locator("summary")
    .boundingBox();
  assert.ok(
    questionContent &&
      detailsSummary &&
      Math.abs(questionContent.x - detailsSummary.x) < 1,
  );
  await chat
    .locator("details")
    .filter({ hasText: "Aggiungi informazioni" })
    .locator("summary")
    .click();
  await chat
    .getByLabel("Aggiungi informazioni")
    .fill("Additional browser detail");
  await chat.getByRole("tab", { name: "Ticket proposto", exact: true }).click();
  await expect(detailsInProposal).toBeHidden();
  await chat.getByRole("tab", { name: "Domande", exact: true }).click();
  await expect(chat.getByLabel("Aggiungi informazioni")).toHaveValue(
    "Additional browser detail",
  );
  await chat.getByRole("button", { name: "Invia informazioni" }).click();
  await chat.getByLabel("Titolo proposto").waitFor();
  await expect(
    chat.getByText(
      "È disponibile una nuova proposta. La tua bozza è stata conservata.",
    ),
  ).toBeVisible();
  assert.equal(
    await chat.getByLabel("Titolo proposto").inputValue(),
    "Browser reviewed proposal",
  );
  await chat.getByRole("button", { name: "Usa la nuova proposta" }).click();
  assert.equal(
    await chat.getByLabel("Titolo proposto").inputValue(),
    "Updated fixture proposal",
  );
  await chat.getByLabel("Titolo proposto").fill("Browser reviewed proposal");
  await page.getByRole("tab", { name: "Ticket proposto", exact: true }).click();
  for (const mode of ["light", "dark"] as const) {
    await setColorMode(page, mode);
    await page.setViewportSize({
      width: mode === "dark" ? 390 : 1440,
      height: 1000,
    });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "Interview fits mobile viewport",
    );
    await page.screenshot({
      path: `.data/test-artifacts/interview-${mode}.png`,
      fullPage: true,
    });
    if (mode === "light")
      await page.screenshot({
        path: ".data/test-artifacts/readme-proposal.png",
      });
  }
  await page.getByRole("button", { name: "Crea ticket", exact: true }).click();
  let dialog = page.getByRole("dialog", {
    name: "Conferma pubblicazione",
    exact: true,
  });
  await expect(
    dialog.getByRole("heading", {
      name: "Conferma pubblicazione",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("heading", {
      name: "Browser reviewed proposal",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(
    dialog.getByRole("button", { name: "Conferma e pubblica", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await expect(
    page.getByRole("button", { name: "Crea ticket", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  dialog = page.getByRole("dialog", {
    name: "Conferma pubblicazione",
    exact: true,
  });
  await dialog
    .getByRole("textbox", { name: "Per confermare, inserisci:" })
    .fill("PUBBLICA");
  await dialog
    .getByRole("button", { name: "Conferma e pubblica", exact: true })
    .focus();
  await page.keyboard.press("Enter");
  await chat.waitFor({ state: "hidden" });
  await expect(
    interviewTable.getByText("Clarify browser behavior", { exact: true }),
  ).toHaveCount(0);
  await expect(
    otherGroup.getByRole("button", {
      name: "Clarify browser behavior",
      exact: true,
    }),
  ).toHaveCount(0);
  const tickets = group.getByRole("table", {
    name: "Ticket assegnati a me",
    exact: true,
  });
  await tickets
    .getByRole("row")
    .filter({ hasText: "Fixture ticket 1" })
    .first()
    .getByRole("button", { name: "Avvia intervista", exact: true })
    .click();
  const existing = page.getByRole("dialog", {
    name: "Intervista sul ticket",
    exact: true,
  });
  let failBusyOnce = true;
  const busyOnceRoute = async (route: Route) => {
    const request = route.request();
    if (
      failBusyOnce &&
      request.method() === "POST" &&
      request.postDataJSON()?.action === "turn"
    ) {
      failBusyOnce = false;
      return route.fulfill({
        status: 429,
        json: {
          statusCode: 429,
          message:
            "Tutti gli agenti AI sono occupati in questo momento. Riprova tra poco.",
          data: {
            code: "runtime-busy",
            referenceId: "00000000-0000-4000-8000-000000000099",
          },
        },
      });
    }
    return route.continue();
  };
  await page.route("**/api/projects/*/interviews/*", busyOnceRoute);
  await existing
    .getByRole("button", { name: "Avvia intervista", exact: true })
    .click();
  await existing.waitFor({ state: "hidden" });
  await expect(
    page.getByText("Agenti AI occupati", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    chat.getByText(
      "Tutti gli agenti AI sono occupati. Puoi riprovare ad avviare l’intervista.",
      { exact: true },
    ),
  ).toBeVisible();
  await page.unroute("**/api/projects/*/interviews/*", busyOnceRoute);
  await chat.getByRole("button", { name: "Riprova", exact: true }).click();
  await expect(
    page.getByText("Quale comportamento è richiesto?", { exact: true }),
  ).toBeVisible();
  await expect(
    chat.getByRole("button", { name: "Genera proposta", exact: true }),
  ).toBeVisible();
  await expect(
    chat.getByText("Richiesta iniziale: Updated fixture", { exact: true }),
  ).toBeVisible();
  const initialContext = chat.locator("details").filter({
    has: page
      .locator("summary")
      .getByText("Richiesta iniziale", { exact: true }),
  });
  await initialContext.locator("summary").click();
  await expect(
    initialContext.getByRole("link", { name: "Updated fixture", exact: true }),
  ).toHaveAttribute("href", /issues\/1$/);
  await expect(
    initialContext.getByText(
      "Original fixture description with clarification",
      { exact: false },
    ),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Genera proposta", exact: true })
    .click();
  await expect(chat.getByLabel("Titolo proposto")).toBeVisible();
  await page
    .getByText("Contenuto originale del ticket", { exact: true })
    .click();
  await expect(
    page.getByText("Original fixture description with clarification", {
      exact: false,
    }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Aggiorna ticket", exact: true })
    .click();
  const updateConfirmation = page.getByRole("dialog", {
    name: "Conferma aggiornamento",
    exact: true,
  });
  await expect(
    updateConfirmation.getByRole("button", {
      name: "Aggiorna ticket",
      exact: true,
    }),
  ).toBeDisabled();
  await updateConfirmation
    .getByLabel("Per confermare, inserisci:")
    .fill("AGGIORNA");
  await updateConfirmation
    .getByRole("button", { name: "Aggiorna ticket", exact: true })
    .click();
  await expect(
    page.getByRole("link", { name: "Apri ticket pubblicato", exact: true }),
  ).toHaveAttribute("href", /issues\/1$/);
  await chat.getByRole("tab", { name: "Domande", exact: true }).click();
  await expect(
    chat.getByText("Richiesta iniziale", { exact: true }),
  ).toBeVisible();
  await expect(
    chat.getByRole("link", { name: "Apri ticket pubblicato", exact: true }),
  ).toBeHidden();
  await expect(
    chat.getByText("Fixture acceptance criterion", { exact: true }),
  ).toBeHidden();
  await chat.getByRole("tab", { name: "Ticket proposto", exact: true }).click();
  await expect(
    chat.getByText("Fixture acceptance criterion", { exact: true }),
  ).toBeVisible();
  await expect(
    chat.getByRole("link", { name: "Apri ticket pubblicato", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await chat.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1440, height: 1000 });
  const stateFilter = group.getByLabel("Stato delle interviste");
  await expect(stateFilter).toContainText("Da avviare");
  await expect(stateFilter.locator(".ds-select-filter-prefix")).toHaveText(
    "Stato",
  );
  await expect(stateFilter.getByText("+4", { exact: true })).toBeVisible();
  assert.ok(
    await stateFilter.evaluate((element) => {
      const value = element.querySelector("span[title]");
      return (
        element.getBoundingClientRect().width > 0 &&
        element.getBoundingClientRect().width <= 240 &&
        !!value &&
        getComputedStyle(value).textAlign === "start"
      );
    }),
    "State filter respects its maximum width and aligns text to the start",
  );
  await stateFilter.evaluate((element) => {
    element.style.width = "220px";
  });
  const badgeFits = await stateFilter.evaluate((element) => {
    const badge = element.querySelector('[aria-label="4 altri selezionati"]');
    const control = element.getBoundingClientRect();
    const bounds = badge?.getBoundingClientRect();
    return (
      !!bounds &&
      bounds.width > 0 &&
      bounds.left >= control.left &&
      bounds.right <= control.right
    );
  });
  assert.ok(
    badgeFits,
    "Additional selections badge stays inside a narrow select",
  );
  await stateFilter.evaluate((element) => {
    element.style.removeProperty("width");
  });
  await stateFilter.evaluate((element) =>
    element.scrollIntoView({ block: "center" }),
  );
  await stateFilter.screenshot({
    path: ".data/test-artifacts/interview-state-select.png",
  });
  await expect(
    interviewTable.getByText("Pubblicata", { exact: true }),
  ).toHaveCount(0);
  await stateFilter.click();
  for (const name of [
    "Analisi in corso",
    "Da avviare",
    "Esito da verificare",
    "In attesa di risposta",
    "Proposta da confermare",
  ]) {
    await expect(
      page.getByRole("option", { name, exact: true }),
    ).toHaveAttribute("aria-selected", "true");
  }
  await page.getByRole("option", { name: "Pubblicata", exact: true }).click();
  await expect(
    page.getByRole("option", { name: "Pubblicata", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await expect(stateFilter).toContainText("+5");
  assert.ok(
    (await stateFilter.evaluate(
      (element) => element.getBoundingClientRect().width,
    )) <= 240,
    "Changing states respects the filter maximum width",
  );
  await expect(
    interviewTable.getByText("Pubblicata", { exact: true }),
  ).toHaveCount(1);
  await stateFilter.click();
  for (const name of [
    "Analisi in corso",
    "Da avviare",
    "Esito da verificare",
    "In attesa di risposta",
    "Proposta da confermare",
    "Pubblicata",
  ]) {
    await page.getByRole("option", { name, exact: true }).click();
  }
  await page.keyboard.press("Escape");
  await expect(stateFilter).toContainText("Tutti gli stati");
  assert.ok(
    (await stateFilter.evaluate(
      (element) => element.getBoundingClientRect().width,
    )) <= 240,
    "Empty selection respects the filter maximum width",
  );
  await expect(
    interviewTable.getByText("Pubblicata", { exact: true }),
  ).toHaveCount(1);
  const removable = interviewTable
    .getByRole("row")
    .filter({ hasText: "Pubblicata" });
  await removable
    .getByRole("button", { name: "Elimina intervista", exact: true })
    .click();
  const removal = page.getByRole("dialog", {
    name: "Elimina intervista",
    exact: true,
  });
  await expect(
    removal.locator("p.ds-type-body").filter({
      hasText:
        "La conversazione sarà eliminata da ForgIA. I ticket esterni rimangono invariati.",
    }),
  ).toBeVisible();
  await removal.getByRole("button", { name: "Annulla", exact: true }).click();
  await expect(removable).toHaveCount(1);
  await removable
    .getByRole("button", { name: "Elimina intervista", exact: true })
    .click();
  await expect(
    removal.getByRole("button", { name: "Elimina", exact: true }),
  ).toBeDisabled();
  await removal
    .getByRole("textbox", { name: "Per confermare, inserisci:" })
    .fill("ELIMINA");
  await removal.getByRole("button", { name: "Elimina", exact: true }).click();
  await expect(removable).toHaveCount(0);
  const longTopic =
    "Long initial request " + "unbroken".repeat(150) + " details".repeat(150);
  await group
    .getByRole("button", { name: "Nuovo ticket con intervista", exact: true })
    .click();
  await modal
    .getByLabel("Esigenza da chiarire", { exact: true })
    .fill(longTopic);
  await modal
    .getByRole("button", { name: "Avvia intervista", exact: true })
    .click();
  await modal.waitFor({ state: "hidden" });
  await expect(
    chat.locator("span[title]").filter({ hasText: "Richiesta iniziale:" }),
  ).toBeVisible();
  for (const [width, mode] of [
    [390, "dark"],
    [1440, "light"],
  ] as const) {
    await page.setViewportSize({ width, height: 1000 });
    await setColorMode(page, mode);
    const contained = await chat.evaluate((element) => {
      const request = element.querySelector("span[title]");
      const close = element.querySelector('[data-slot="close"]');
      const bounds = request?.getBoundingClientRect();
      const closeBounds = close?.getBoundingClientRect();
      const panel = element.getBoundingClientRect();
      return (
        !!request &&
        !!bounds &&
        !!closeBounds &&
        request.scrollWidth > request.clientWidth &&
        bounds.right <= closeBounds.left &&
        closeBounds.right <= panel.right &&
        closeBounds.left >= panel.left &&
        element.scrollWidth <= element.clientWidth
      );
    });
    assert.ok(
      contained,
      "Long initial request truncates without overlapping the close button or overflowing the panel",
    );
    await chat.screenshot({
      path: `.data/test-artifacts/interview-long-request-${mode}.png`,
    });
  }
  // Uploading changes the conversation context. Use the final open interview.
  await expect(
    chat.getByLabel("La tua risposta", { exact: true }),
  ).toBeVisible();
  const interviewUrl =
    root + "/interviews/" + new URL(page.url()).searchParams.get("interview");
  const saved = await json(await api.get(interviewUrl));
  const requestId = randomUUID();
  const png = await sharp({
    create: { width: 13, height: 7, channels: 3, background: "#425780" },
  })
    .png()
    .toBuffer();
  const attached = await json(
    await api.post(interviewUrl + "/attachments", {
      headers,
      multipart: {
        revision: String(saved.revision),
        requestId,
        file: { name: "saved-preview.png", mimeType: "image/png", buffer: png },
      },
    }),
  );
  await page.reload();
  const preview = chat.getByRole("link", {
    name: "saved-preview.png",
    exact: true,
  });
  const file = interviewUrl + "/attachments/" + requestId;
  await expect(preview).toHaveAttribute("href", new URL(file).pathname);
  await expect(preview).toHaveAttribute("rel", "noopener noreferrer");
  // Use Chromium's link download gesture for the sandboxed document.
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    preview.click({ modifiers: ["Alt"] }),
  ]);
  try {
    assert.equal(download.url(), file);
    assert.deepEqual(await readFile(await download.path()), png);
  } finally {
    await download.delete();
  }
  await json(
    await api.delete(file + "?revision=" + attached.revision, { headers }),
  );
  await page.reload();
  await expect(chat).toBeVisible();
  await expect(preview).toHaveCount(0);
  await page.keyboard.press("Escape");
  await chat.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1440, height: 1050 });
  await setColorMode(page, "light");
}
