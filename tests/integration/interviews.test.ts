import { resolve } from "node:path";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import {
  chromium,
  expect,
  request,
  type APIRequestContext,
  type Locator,
} from "@playwright/test";
import { totp } from "../support/totp";
import { createBrowserDiagnostics } from "../support/browser-diagnostics";
import { integrationExec } from "../support/integration-container";
import type { SavedInterview } from "../../shared/schemas/saved-interviews";

const base = process.env.FORGIA_TEST_URL!;
const headers = { Origin: base };
const password = "Interview password! 6295";
const button = (parent: Locator, name: string) =>
  parent.getByRole("button", { name, exact: true });

async function postJson(
  api: APIRequestContext,
  path: string,
  data: unknown,
  status = 200,
) {
  const response = await api.post(path, { data, headers });
  assert.equal(response.status(), status, path + " " + response.status());
  return response.json();
}
async function authenticate(api: APIRequestContext, email: string) {
  const post = postJson.bind(null, api);
  await post("/api/auth/sign-in/email", { email, password });
  const { totpURI } = await post("/api/auth/two-factor/enable", {
    method: "totp",
    password,
  });
  await post("/api/auth/two-factor/verify-totp", { code: totp(totpURI) });
  return (await (await api.get("/api/identity")).json()).user.id;
}

test(
  "Interviews with real Pi sessions and isolated ticket providers",
  { timeout: 300000 },
  async (t) => {
    assert.equal(new URL(base).hostname, "127.0.0.1");
    assert.match(
      process.env.FORGIA_TEST_PROJECT ?? "",
      /^forgia-identity-test-[a-f0-9-]{36}$/,
    );
    const connectionString = process.env.FORGIA_TEST_DATABASE_URL!;
    assert.equal(new URL(connectionString).pathname, "/forgia_test");
    assert.equal(new URL(connectionString).hostname, "127.0.0.1");
    const db = new pg.Pool({ connectionString });
    // Independent scenarios share only this disposable installation.
    const resetQuota = () => db.query("DELETE FROM forgia_rate_limit");
    const browser = await chromium.launch();
    const context = await browser.newContext({
      baseURL: base,
      viewport: { width: 1440, height: 1050 },
    });
    const outsider = await request.newContext({ baseURL: base });
    const diagnostics = createBrowserDiagnostics(base);
    await diagnostics.attach(context);
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const api = context.request;
    const post = postJson.bind(null, api);
    const get = async (path: string) => {
      const response = await api.get(path);
      assert.equal(response.status(), 200, path);
      return response.json();
    };
    try {
      const email = "author@example.test";
      await post(
        "/api/setup",
        {
          email,
          password,
          name: "Irene",
          instanceName: "Interviews",
          bootstrapToken: "integration-only-bootstrap-token-32-characters",
        },
        201,
      );
      await authenticate(api, email);
      const monitor = await api.patch("/api/admin/monitor-settings", {
        headers,
        data: { metricsEnabled: true },
      });
      assert.equal(monitor.status(), 200);
      const metrics = () => get("/api/admin/metrics?scope=company&window=1h");
      const invited = "other@example.test";
      const { link } = await post(
        "/api/admin/invitations",
        { email: invited, delivery: "link" },
        201,
      );
      await postJson(
        outsider,
        "/api/invitations/accept",
        {
          email: invited,
          name: "Ivo",
          password,
          token: new URLSearchParams(new URL(link).hash.slice(1)).get("token"),
        },
        201,
      );
      const personId = await authenticate(outsider, invited);
      const { id: clientId } = await post(
        "/api/clients",
        { name: "Interview client", description: "" },
        201,
      );
      const { id } = await post(
        "/api/projects",
        { clientId, name: "Interview project", description: "" },
        201,
      );
      const root = "/api/projects/" + id,
        list = root + "/interviews";
      await post(root + "/people/add", {
        revision: (await get(root)).revision,
        personId,
      });
      const provider = "openai-compatible";
      await post("/api/ai", {
        action: "connectKey",
        provider,
        apiKey: "fixture-interview",
        baseUrl: "http://model:8080/v1",
      });
      const { instanceId, revision } = (await get("/api/ai")).items[0];
      await post("/api/ai", {
        provider,
        action: "configure",
        instanceId,
        revision,
        model: "fixture-main",
        isDefault: true,
      });
      const repo = await post(root + "/repositories", {
        name: "Interview sources",
        url: "https://git-fixture:9443/interview-api.git",
        visibility: "public",
        username: "",
        token: "",
        credentialMode: "temporary",
        referenceBranch: "main",
      });
      for (const [path, content] of [
        [root, "PROJECT_MARK"],
        ["/api/admin", "ORG_MARK"],
        [root, "INACTIVE_MARK"],
      ] as const) {
        await post(
          path + "/knowledge",
          {
            title: "Policy " + content,
            category: "conventions",
            content,
            enabled: content !== "INACTIVE_MARK",
          },
          201,
        );
      }
      const connections = new Map<string, string>();
      for (const [provider, externalProject] of Object.entries({
        redmine: "7",
        gitlab: "71",
        github: "fixture/github-repo",
        jira: "10000",
      })) {
        const jira = provider === "jira";
        const system = await post("/api/ticketing/systems", {
          name: "Interview " + provider,
          provider,
          url: jira
            ? "https://forgia-fixture.atlassian.net"
            : "https://git-fixture:9443/" + provider + "/interviews",
        });
        const path = "/api/ticketing/systems/" + system.id;
        if (jira) {
          const { url } = await post(path, { action: "jira-login" });
          const state = new URL(url).searchParams.get("state");
          const callback = await api.get(
            "/api/ticketing/jira/callback?state=" + state + "&code=jira-admin",
            { maxRedirects: 0 },
          );
          assert.equal(callback.status(), 303);
        } else
          await post(path, {
            action: "credential",
            key: "fixture-" + provider + "-admin",
          });
        const connection = await post(root + "/ticketing", {
          systemId: system.id,
          externalProject,
          ...(jira ? { issueTypeId: "10001" } : {}),
        });
        connections.set(provider, connection.id);
      }
      const dialog = (name: string) =>
        page.getByRole("dialog", { name, exact: true });
      const chat = dialog("Intervista con Pi"),
        create = dialog("Nuovo ticket con intervista");
      const topic = create.getByLabel("Esigenza da chiarire");
      const answer = chat.getByLabel("La tua risposta");
      const title = chat.getByLabel("Titolo proposto").first();
      const current = () =>
        list + "/" + new URL(page.url()).searchParams.get("interview");
      const read = async (): Promise<SavedInterview> => get(current());
      const open = async (provider: string, text: string) => {
        await page.goto("/projects/" + id + "#ticket");
        await page
          .getByRole("tab", { name: new RegExp("^Interview " + provider) })
          .click();
        await page
          .getByRole("button", {
            name: "Nuovo ticket con intervista",
            exact: true,
          })
          .click();
        await topic.fill(text);
      };
      const begin = async () => {
        await button(create, "Avvia intervista").click();
        await expect(create).toBeHidden();
      };
      const question = async () => {
        await expect(answer).toBeEnabled({ timeout: 15000 });
        return read();
      };
      await t.test(
        "stream replay from a second web replica and navigation during a live turn",
        async () => {
          await open("redmine", "STREAM_MARK");
          await begin();
          const stream = chat.getByTestId("interview-stream");
          await expect(stream).toContainText("Lettura in corso", {
            timeout: 15000,
          });

          const active = await read();
          assert.equal(active.state, "running");
          assert.equal(
            (await outsider.get(current() + "/stream")).status(),
            403,
          );
          await post(
            current(),
            { action: "turn", revision: active.revision, answer: "concurrent" },
            409,
          );
          // Send cookies via stdin only. This second web process has no local state for this job.
          const cookie = (await context.cookies(base))
            .map((c) => c.name + "=" + c.value)
            .join("; ");
          const replay = integrationExec(
            "forgia",
            [
              "node",
              "--input-type=module",
              "-e",
              `
 import {readFileSync} from "node:fs";
 const response=await fetch("http://observer:3000"+process.argv[1],{
 headers:{cookie:readFileSync(0,"utf8")},signal:AbortSignal.timeout(6000)});
 if(!response.ok) process.exit(1);
 let text="";
 for await(const part of response.body) {
   text+=Buffer.from(part).toString();
   if(text.includes("Lettura in corso")) break;
 }
 process.stdout.write(text);`,
              current() + "/stream",
            ],
            cookie,
          ).toString();
          assert.match(replay, /"stage":"thinking"/);
          assert.match(replay, /"tool":"read"/);
          assert.match(replay, /README.md/);
          assert.match(replay, /Lettura in corso/);

          await page.reload();
          await expect(stream).toContainText("Lettura in corso", {
            timeout: 10000,
          });
          integrationExec("forgia", [
            "node",
            "-e",
            "fetch('http://model:8080/continue').then(r=>process.exit(r.ok?0:1))",
          ]);
          const saved = await question();
          assert.equal(saved.output?.reply.kind, "question");
          assert.equal(saved.history.length, 0);
          assert.equal(saved.usage?.input, 240);
          assert.equal(saved.usage?.output, 24);
          const recorded = await metrics();
          assert.equal(recorded.summary.turnsTotal, 1);
          assert.equal(recorded.summary.turnsSucceeded, 1);
          assert.equal(recorded.summary.inputTokens, saved.usage.input);
          assert.equal(recorded.summary.outputTokens, saved.usage.output);
          assert.equal(recorded.providers[0].provider, provider);
          assert.equal(recorded.providers[0].model, "fixture-main");
          assert.equal(
            (
              await db.query(
                "SELECT project_id FROM public.forgia_runtime_turn_metric",
              )
            ).rows[0].project_id,
            id,
          );
          assert.ok(recorded.runtime.available);
          assert.ok(
            recorded.runtime.snapshot.workers.some(
              (worker: { turnsCompleted: number }) =>
                worker.turnsCompleted >= 1,
            ),
          );
          await chat.getByText("Consumo token", { exact: true }).click();
          await expect(
            chat.getByText(/240 token in ingresso.*24 in uscita/),
          ).toBeVisible();
          assert.equal(
            saved.output.reply.question,
            "Lettura in corso. Verificato README fixture-main ORG_MARK PROJECT_MARK?",
          );
        },
      );

      const operation = (action: string) =>
        page.waitForResponse(
          (r) =>
            r.request().method() === "POST" &&
            /\/interviews\/[a-f0-9-]+$/.test(r.url()) &&
            r.request().postDataJSON().action === action,
        );
      const publish = async (label: string, status = 200) => {
        const path = current();
        await button(chat, label).click();
        const confirmation = dialog("Conferma pubblicazione");
        await confirmation.getByPlaceholder("Digita PUBBLICA").fill("PUBBLICA");
        const result = operation("publish");
        await button(confirmation, "Conferma e pubblica").click();
        const response = await result;
        assert.equal(response.status(), status);
        if (status === 200) {
          const record: SavedInterview = await response.json();
          assert.equal(record.state, "published");
          await expect(chat).toBeHidden();
          assert.equal((await api.get(path)).status(), 404);
          return record.output?.publishedTickets ?? [];
        }
        return [];
      };
      const receipts = (): {
        id: number | string;
        parent?: number | string;
        provider: string;
        description: string;
        title: string;
        link?: number;
        lost?: boolean;
      }[] =>
        integrationExec("git-fixture", ["cat", "/tmp/interview-writes"])
          .toString()
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
      const propose = async () => {
        await answer.fill("ANSWER_MARK");
        await button(chat, "Invia risposta").click();
        await expect(title).toHaveValue("Proposta iniziale", {
          timeout: 12000,
        });
      };
      const removeFirst = async () => {
        const children = chat
          .locator("details")
          .filter({ hasText: /Sotto-task \d/ });
        await expect(children).toHaveCount(2);
        await button(children.first(), "Rimuovi").click();
        await expect(children).toHaveCount(1);
        await expect(children).toContainText("Attività figlia");
        await children.locator("summary").click();
        return children;
      };
      for (const [provider, connectionId] of connections) {
        await t.test(
          provider + " from interview through edited multi-ticket publication",
          async () => {
            await open(provider, "SPLIT_MARK " + provider);
            const project = provider === "redmine" || provider === "gitlab",
              organization = provider === "redmine" || provider === "github";
            if (!project)
              await create.getByText(/^Includi knowledge di progetto/).click();
            if (!organization)
              await create
                .getByText(/^Includi knowledge dell’organizzazione/)
                .click();
            await begin();
            const first = await question();
            assert.equal(first.connectionId, connectionId);
            assert.equal(first.useProjectKnowledge, project);
            assert.equal(first.useOrganizationKnowledge, organization);
            assert.equal(first.output?.reply.kind, "question");
            assert.equal(
              first.output.reply.question,
              "Verificato README fixture-main" +
                (organization ? " ORG_MARK" : "") +
                (project ? " PROJECT_MARK" : "") +
                "?",
            );
            assert.equal(first.output.consulted[0]?.repositoryId, repo.id);
            await propose();
            await page.reload();
            await expect(title).toHaveValue("Proposta iniziale");
            const child = await removeFirst();
            await title.fill("Principal " + provider);
            await chat
              .getByLabel("Descrizione proposta")
              .first()
              .fill("Requisito rivisto");
            await chat
              .getByLabel("Criteri di accettazione")
              .first()
              .fill(" Uno \n\n Due ");
            await chat.getByLabel("Punti aperti").first().fill("Valutare?");
            await child.getByLabel("Titolo proposto").fill("Child " + provider);
            await child.getByLabel("Criteri di accettazione").fill("Tre");
            if (provider === "gitlab") {
              await expect(
                button(chat, "Crea epic e 1 sotto-task"),
              ).toHaveCount(0);
              await button(chat, "Crea ticket").click();
              const confirmation = dialog("Conferma pubblicazione");
              await expect(confirmation).toContainText("un solo ticket");
              await button(confirmation, "Annulla").click();
            }
            const written = await publish(
              provider === "gitlab"
                ? "Crea ticket"
                : "Crea epic e 1 sotto-task",
            );
            const remote = receipts().filter(
              (row) => row.provider === provider,
            );
            const records = remote.filter((row) => !row.link);
            assert.deepEqual(
              records.map((row) => String(row.id)),
              written.map((item) => item.id),
            );
            assert.deepEqual(
              records.map((row) => row.title),
              provider === "gitlab"
                ? ["Principal " + provider]
                : ["Principal " + provider, "Child " + provider],
            );
            const description = records[0]!.description;
            for (const part of ["Requisito rivisto", "Uno", "Due", "Valutare?"])
              assert.ok(description.includes(part), part);
            assert.ok(!description.includes("Da rimuovere"));
            if (provider === "gitlab") {
              assert.match(
                description,
                /## Sotto-task[\s\S]*Child gitlab[\s\S]*Tre/,
              );
            } else {
              assert.match(records[1]!.description, /Tre/);
              if (provider === "github") {
                assert.equal(remote[2]?.link, records[1]!.id);
                assert.equal(remote[2]?.parent, records[0]!.id);
              } else assert.equal(records[1]!.parent, records[0]!.id);
            }
          },
        );
      }

      const reviewRecovery = async () => {
        await page.reload();
        await chat.getByRole("tab", { name: "Ticket proposto" }).click();
        const retry = button(chat, "Riprova pubblicazione");
        await expect(retry).toBeDisabled();
        await expect(title).toBeDisabled();
        await expect(button(chat, "Rimuovi")).toHaveCount(0);
        await chat.getByLabel("Esito della verifica esterna").click();
        return retry;
      };
      const confirmRecovery = async (retry: Locator, status = 200) => {
        const confirmation = dialog("Riprova pubblicazione");
        await retry.click();
        const submit = button(confirmation, "Riprova pubblicazione");
        const text = confirmation.getByPlaceholder("Digita RIPROVA");
        await text.fill("RIPROV");
        await expect(submit).toBeDisabled();
        await button(confirmation, "Annulla").click();
        await expect(confirmation).toBeHidden();
        const before = receipts();
        await retry.click();
        await text.fill("RIPROVA");
        const result = operation("publish");
        await submit.click();
        const response = await result;
        assert.equal(response.status(), status);
        if (status !== 200) assert.deepEqual(receipts(), before);
        else {
          const saved: SavedInterview = await response.json();
          assert.equal(saved.state, "published");
          await expect(chat).toBeHidden();
          return saved;
        }
      };
      await resetQuota();
      await t.test(
        "rejected then uncertain child, immutable prefix and explicit recovery by ID",
        async () => {
          await open("redmine", "SPLIT_MARK Partial delivery");
          await begin();
          await question();
          await propose();
          const child = await removeFirst();
          await title.fill("Partial delivery");
          const childTitle = child.getByLabel("Titolo proposto");
          await childTitle.fill("__write_reject__");
          await publish("Crea epic e 1 sotto-task", 422);
          await page.reload();
          await expect(title).toBeDisabled();
          const partial = await read();
          const parent = partial.output?.publishedTickets?.[0];
          assert.ok(parent);
          assert.equal(partial.state, "proposal");
          assert.equal(parent.subject, "Partial delivery");
          const proposal = partial.output?.reply;
          assert.equal(proposal?.kind, "proposal");
          await post(
            current(),
            {
              revision: partial.revision,
              action: "proposal",
              proposal: {
                title: "Overwrite",
                description: "Invalid",
                criteria: ["Rejected"],
              },
            },
            409,
          );
          await child.locator("summary").click();
          await expect(childTitle).toHaveValue("__write_reject__");
          await childTitle.fill("Child redmine");
          await child
            .getByLabel("Descrizione proposta")
            .fill("__lost_receipt__");
          await publish("Crea epic e 1 sotto-task", 409);
          const pending = await read();
          assert.equal(pending.state, "uncertain");
          assert.equal(pending.output?.pendingPublication, 1);
          const records = receipts();
          const created = records.at(-1)!;
          assert.equal(created.title, "Child redmine");
          assert.equal(String(created.parent), parent.id);
          await post(
            current(),
            {
              action: "publish",
              confirmed: true,
              retry: true,
              revision: pending.revision,
            },
            409,
          );
          // The previously published namesake belongs to a different epic.
          const unrelated = records.find(
            (item) =>
              item.title === created.title && item.parent !== created.parent,
          );
          assert.ok(unrelated);
          await post(
            current(),
            {
              action: "publish",
              confirmed: true,
              retry: true,
              revision: pending.revision,
              reconciliation: { ticketId: String(unrelated.id) },
            },
            409,
          );
          assert.equal((await read()).state, "uncertain");
          for (const id of [parent.id, String(created.id)]) {
            const retry = await reviewRecovery();
            await page.getByRole("option", { name: /Ho trovato/ }).click();
            const field = chat.getByLabel(
              "ID numerico del ticket da recuperare",
            );
            await field.fill("abc");
            await expect(retry).toBeDisabled();
            await field.fill(id);
            const recovered = await confirmRecovery(
              retry,
              id === parent.id ? 409 : 200,
            );
            if (recovered)
              assert.deepEqual(
                recovered.output?.publishedTickets?.map((item) => item.id),
                [parent.id, id],
              );
            assert.deepEqual(receipts(), records);
          }
          assert.equal(
            records.filter((item) => item.title === "Partial delivery").length,
            1,
          );
        },
      );
      await t.test(
        "lost request before write remains frozen until explicit negative reconciliation",
        async () => {
          await open("github", "Lost request");
          await begin();
          await question();
          await propose();
          await title.fill("__not_applied__");
          await publish("Crea ticket", 409);
          const history = receipts();
          assert.equal(history.at(-1)?.lost, true);
          const pending = await read();
          assert.equal(pending.output?.pendingPublication, 0);
          const retry = await reviewRecovery();
          await page.getByRole("option", { name: /Ho verificato/ }).click();
          assert.deepEqual(receipts(), history);
          const saved = await confirmRecovery(retry);
          assert.equal(receipts().length, history.length + 1);
          assert.equal(
            String(receipts().at(-1)?.id),
            saved?.publishedTicket?.id,
          );
        },
      );

      await resetQuota();
      await t.test(
        "resumed session counts usage once, keeps unsaved edits and accepts an incoming proposal",
        async () => {
          await open("redmine", "Review versions");
          await begin();
          await question();
          await propose();
          const second = await read();
          const desc = chat.getByLabel("Descrizione proposta");
          const criteria = chat.getByLabel("Criteri di accettazione");
          const points = chat.getByLabel("Punti aperti");
          await title.fill("Local title");
          await desc.fill("Local description");
          await criteria.fill("Local criterion");
          await points.fill("Local question");
          await chat.getByRole("tab", { name: "Domande" }).click();
          await chat
            .locator("summary")
            .filter({ hasText: "Aggiungi informazioni" })
            .click();
          await chat.getByLabel("Aggiungi informazioni").fill("REVIEW_MARK");
          await button(chat, "Invia informazioni").click();
          const apply = button(chat, "Usa la nuova proposta");
          await expect(apply).toBeVisible({ timeout: 10000 });
          for (const [field, value] of [
            [title, "Local title"],
            [desc, "Local description"],
            [criteria, "Local criterion"],
            [points, "Local question"],
          ] as const)
            await expect(field).toHaveValue(value);
          await apply.click();
          await expect(title).toHaveValue("Nuova versione");
          await expect(criteria).toHaveValue("Criterio iniziale");
          await expect(points).toHaveValue("");
          const fresh = await read();
          const proposal = {
            title: "Saved title",
            description: "Revised description",
            criteria: ["First", "Second"],
            openQuestions: ["Review?"],
          };
          const save = {
            action: "proposal",
            proposal,
            revision: fresh.revision,
          };
          await post(
            current(),
            { ...save, proposal: { ...proposal, criteria: [] } },
            400,
          );
          await postJson(outsider, current(), save, 403);
          await post(current(), save);
          await post(
            current(),
            { ...save, proposal: { ...proposal, title: "Stale title" } },
            409,
          );
          await page.reload();
          await expect(title).toHaveValue(proposal.title);
          await expect(desc).toHaveValue(proposal.description);
          await expect(criteria).toHaveValue("First\nSecond");
          await expect(points).toHaveValue("Review?");
          // Two completions per turn, each with 120 input and 12 output tokens.
          assert.equal(second.usage?.input, 480);
          assert.equal(fresh.usage?.output, 72);
        },
      );
      const pick = async (target: Locator, name: string, content: string) => {
        const chooser = page.waitForEvent("filechooser");
        await button(target, "Allega file").first().click();
        await (
          await chooser
        ).setFiles({
          name,
          mimeType: "text/plain",
          buffer: Buffer.from(content),
        });
        await expect(
          target.getByText(name, { exact: true }).first(),
        ).toBeVisible();
      };
      const paste = async (target: Locator) => {
        await context.grantPermissions(["clipboard-read", "clipboard-write"], {
          origin: base,
        });
        await target.focus();
        await page.evaluate(async () => {
          const canvas = document.createElement("canvas");
          const image = await new Promise<Blob>((resolve) =>
            canvas.toBlob((blob) => resolve(blob!), "image/png"),
          );
          await navigator.clipboard.write([
            new ClipboardItem({ "image/png": image }),
          ]);
        });
        await page.keyboard.press("Control+v");
      };
      await t.test(
        "picker, clipboard, deletion and reanalysis with a clean session",
        async () => {
          await open("github", "Upload and refresh");
          await pick(create, "remove.txt", "REMOVE_MARK");
          await button(create, "Rimuovi allegato").click();
          await expect(create.getByText("remove.txt")).toHaveCount(0);
          await pick(create, "spec.txt", "DOC_MARK");
          await paste(topic);
          await expect(
            create.getByText("image.png", { exact: true }),
          ).toBeVisible();
          await begin();
          const first = await question();
          assert.deepEqual(
            first.attachments?.map((a) => a.name),
            ["spec.txt", "image.png"],
          );
          assert.equal(first.output?.reply.kind, "question");
          assert.match(first.output.reply.question, /DOC_MARK image.png/);
          assert.doesNotMatch(first.output.reply.question, /REMOVE_MARK/);
          await page.reload();
          await expect(answer).toBeEnabled();
          await paste(answer);
          await expect(button(chat, "Rimuovi allegato")).toHaveCount(1);
          const remove = page.waitForResponse(
            (r) =>
              r.request().method() === "DELETE" &&
              r.url().includes("/attachments/"),
          );
          await button(chat, "Rimuovi allegato").click();
          assert.equal((await remove).status(), 200);
          await expect(button(chat, "Rimuovi allegato")).toHaveCount(0);
          await pick(chat, "turn.txt", "TURN_MARK");
          await expect(button(chat, "Genera proposta")).toBeDisabled();
          await button(chat, "Aggiorna analisi").click();
          await expect(title).toBeVisible();
          const saved = await read();
          assert.deepEqual(
            saved.attachments?.map((a) => a.name),
            ["spec.txt", "image.png", "turn.txt"],
          );
          assert.equal(saved.output?.reply.kind, "proposal");
          assert.match(saved.output.reply.description, /DOC_MARK TURN_MARK/);
          const file = first.attachments![0]!;
          const path =
            current() +
            "/attachments/" +
            file.id +
            "?revision=" +
            saved.revision;
          assert.equal(
            (await outsider.delete(path, { headers })).status(),
            403,
          );
          assert.equal((await api.delete(path, { headers })).status(), 200);
          const dirty = await read();
          assert.ok(dirty.output?.contextDirty);
          await post(
            current(),
            { action: "publish", confirmed: true, revision: dirty.revision },
            409,
          );
          await page.reload();
          await expect(button(chat, "Crea ticket")).toBeDisabled();
          await chat.getByRole("tab", { name: "Domande" }).click();
          await button(chat, "Aggiorna analisi").click();
          await expect(title).toBeEnabled({ timeout: 10000 });
          const rebuilt = await read();
          assert.equal(rebuilt.output?.reply.kind, "proposal");
          assert.match(rebuilt.output.reply.description, /TURN_MARK/);
          assert.doesNotMatch(rebuilt.output.reply.description, /DOC_MARK/);
        },
      );
      await t.test(
        "file drop in the initial request and answer preserves typed text",
        async () => {
          const files = await mkdtemp(resolve(tmpdir(), "forgia-drop-"));
          t.after(() => rm(files, { recursive: true, force: true }));
          const drag = async (
            target: Locator,
            name: string,
            content: string,
            multiple = false,
          ) => {
            const file = resolve(files, name);
            await writeFile(file, content);
            await target.click({ trial: true });
            const box = await target.boundingBox();
            assert.ok(box);
            const session = await context.newCDPSession(page);
            for (const type of ["dragEnter", "dragOver", "drop"] as const)
              await session.send("Input.dispatchDragEvent", {
                type,
                x: box.x + 25,
                y: box.y + 10,
                data: {
                  items: [],
                  files: multiple ? [file, resolve("package.json")] : [file],
                  dragOperationsMask: 1,
                },
              });
            await session.detach();
          };
          await open("gitlab", "Keep this request");
          await drag(topic, "story.txt", "DOC_MARK", true);
          await expect(
            page.getByText("Trascina un solo file alla volta.").first(),
          ).toBeVisible();
          await expect(
            create.getByText("story.txt", { exact: true }),
          ).toHaveCount(0);
          await drag(topic, "story.txt", "DOC_MARK");
          await expect(
            create.getByText("story.txt", { exact: true }),
          ).toBeVisible();
          await expect(topic).toHaveValue("Keep this request");
          await begin();
          await question();
          await answer.fill("ANSWER_MARK");
          await drag(answer, "detail.txt", "TURN_MARK");
          await expect(
            chat.getByText("detail.txt", { exact: true }),
          ).toBeVisible();
          await expect(answer).toHaveValue("ANSWER_MARK");
          await button(chat, "Aggiorna analisi").click();
          await expect(title).toBeVisible();
          await page.reload();
          await expect(chat.getByLabel("Descrizione proposta")).toHaveValue(
            /DOC_MARK TURN_MARK/,
          );
        },
      );

      await resetQuota();
      for (const [provider, issue, externalId] of [
        ["jira", "Jira fixture 1", "50001"],
        ["gitlab", "GitLab issue 1", "1"],
      ] as const) {
        await t.test(
          provider +
            " existing issue with non-default model, manual generation and confirmed update",
          async () => {
            const split = provider === "gitlab";
            await page.goto("/projects/" + id + "#ticket");
            await page
              .getByRole("tab", { name: new RegExp("^Interview " + provider) })
              .click();
            const row = page
              .getByRole("row")
              .filter({ hasText: new RegExp(issue + "\\b") });
            await button(row, "Avvia intervista").click();
            const existing = dialog("Intervista sul ticket");
            await expect(existing).toContainText(issue);
            await existing.getByLabel("Modello AI").click();
            await page.getByRole("option", { name: /fixture-other/ }).click();
            await button(existing, "Avvia intervista").click();
            const saved = await question();
            assert.equal(saved.model, "fixture-other");
            assert.equal(saved.originalTicket?.id, externalId);
            assert.equal(saved.output?.reply.kind, "question");
            assert.match(
              saved.output.reply.question,
              split
                ? /fixture-other.*Original fixture description/
                : /fixture-other.*Jira fixture description/,
            );
            // Reproduce an error notification still present over the Jira
            // editor. The primary action must work before the toast expires.
            const notification = page
              .locator(".forgia-notification-error")
              .last();
            if (!split) {
              await chat.locator('input[type="file"]').setInputFiles({
                name: "empty.txt",
                mimeType: "text/plain",
                buffer: Buffer.alloc(0),
              });
              await expect(notification).toBeVisible();
            }
            await button(chat, "Genera proposta").click();
            await expect(title).toHaveValue("Proposta iniziale");
            if (split) await removeFirst();
            await title.fill("Changed existing issue");
            if (!split) await expect(notification).toBeVisible();
            await button(chat, "Aggiorna ticket").click();
            if (!split) await expect(notification).toBeVisible();
            const confirm = dialog("Conferma aggiornamento");
            if (split) await expect(confirm).toContainText("un solo ticket");
            await confirm.getByPlaceholder("Digita AGGIORNA").fill("AGGIORNA");
            const published = operation("publish");
            await button(confirm, "Aggiorna ticket").click();
            assert.equal((await published).status(), 200);
            await page.reload();
            const retained = await read();
            assert.equal(retained.state, "published");
            assert.equal(retained.publishedTicket?.id, externalId);
            assert.equal(
              retained.publishedTicket?.subject,
              "Changed existing issue",
            );
            await chat.getByRole("tab", { name: "Ticket proposto" }).click();
            await expect(
              chat.getByText("Changed existing issue", { exact: true }).first(),
            ).toBeVisible();
            assert.equal(String(receipts().at(-1)?.id), externalId);
            if (split)
              assert.match(receipts().at(-1)!.description, /Attività figlia/);
          },
        );
      }
      await t.test(
        "failed partial stream is discarded, retry is explicit",
        async () => {
          await open("github", "INTERRUPT_MARK");
          const before = (await metrics()).summary;
          const failed = operation("turn");
          await diagnostics.allowFailure(
            (url, status) => url.includes("/interviews/") && status === 502,
            async () => {
              await begin();
              assert.equal((await failed).status(), 502);
              await expect(button(chat, "Riprova").first()).toBeEnabled();
            },
          );
          const interrupted = (await metrics()).summary;
          assert.equal(interrupted.turnsFailed, before.turnsFailed + 1);
          assert.equal(interrupted.inputTokens, before.inputTokens);
          assert.equal(interrupted.outputTokens, before.outputTokens);
          const failedTurn = await read();
          assert.equal(failedTurn.state, "ready");
          assert.equal(failedTurn.output, null);
          await expect(chat.getByTestId("interview-stream")).toHaveCount(0);
          await button(chat, "Riprova").first().click();
          const recovered = await question();
          assert.equal(recovered.output?.reply.kind, "question");
          const after = (await metrics()).summary;
          assert.equal(after.turnsSucceeded, before.turnsSucceeded + 1);
          assert.equal(
            after.inputTokens - before.inputTokens,
            recovered.usage?.input,
          );
          assert.equal(
            after.outputTokens - before.outputTokens,
            recovered.usage?.output,
          );
          assert.match(recovered.output.reply.question, /Verificato README/);
          assert.doesNotMatch(
            JSON.stringify(recovered.output),
            /Testo da scartare/,
          );
          assert.equal(recovered.history.length, 0);
        },
      );
      await t.test(
        "an interrupted answer can be replaced without replaying the discarded draft",
        async () => {
          await open("redmine", "Resume a question");
          await begin();
          const first = await question();
          await answer.fill("DISCARDED_MARK");
          const failed = operation("turn");
          await diagnostics.allowFailure(
            (url, status) => url.includes("/interviews/") && status === 502,
            async () => {
              await button(chat, "Invia risposta").click();
              assert.equal((await failed).status(), 502);
              await expect(answer).toBeEnabled();
            },
          );
          await page.reload();
          await expect(answer).toHaveValue("DISCARDED_MARK");
          const saved = await read();
          assert.deepEqual(saved.usage, first.usage);
          assert.equal(saved.history.length, 0);
          await propose();
          const result = await read();
          assert.equal(result.history.length, 1);
          assert.equal(result.history[0]?.answer, "ANSWER_MARK");
          assert.equal(result.output?.reply.kind, "proposal");
          assert.doesNotMatch(
            result.output.reply.description,
            /DISCARDED_MARK/,
          );
          assert.equal(result.usage?.input, 480);
        },
      );
      await resetQuota();
      await t.test(
        "obsolete remote at start and next turn, model changes from list and chat",
        async () => {
          const original = (await get(root + "/repositories")).items[0].headOid;
          integrationExec("git-fixture", [
            "git",
            "--git-dir=/tmp/git-fixtures/interview-api.git",
            "fetch",
            "/tmp/git-work",
            "main:main",
          ]);
          await open("redmine", "Stale remote");
          const creation = page.waitForResponse(
            (r) => r.request().method() === "POST" && r.url() === base + list,
          );
          await begin();
          const created: SavedInterview = await (await creation).json();
          const path = list + "/" + created.id;
          const warning = dialog("Copie dei repository non aggiornate");
          const confirm = button(warning, "Prosegui con le copie disponibili");
          const accept = async () => {
            await expect(confirm).toBeDisabled();
            await warning.getByPlaceholder("Digita PROSEGUI").fill("PROSEGUI");
            await confirm.click();
          };
          await expect(warning).toContainText(
            "Interview sources · Aggiornamento disponibile",
          );
          await button(warning, "Annulla").click();
          const ready = await get(path);
          assert.equal(ready.state, "ready");
          assert.equal(ready.sourceCheck[0].freshness, "stale");
          await post(path, { action: "turn", revision: ready.revision }, 409);
          const row = page.getByRole("row").filter({ hasText: "Stale remote" });
          await button(row, "Cambia modello").click();
          const change = dialog("Cambia modello");
          const choose = async (parent: Locator, model: string) => {
            await parent.getByLabel("Modello per questa intervista").click();
            await page.getByRole("option", { name: new RegExp(model) }).click();
          };
          await choose(change, "fixture-other");
          await button(change, "Salva").click();
          await expect(change).toBeHidden();
          await page.reload();
          await button(row, "Cambia modello").click();
          await expect(
            change.getByLabel("Modello per questa intervista"),
          ).toContainText("fixture-other");
          await page.keyboard.press("Escape");
          await button(row, "Avvia intervista").click();
          await accept();
          const saved = await question();
          assert.equal(saved.model, "fixture-other");
          assert.equal(saved.output?.reply.kind, "question");
          assert.match(saved.output.reply.question, /fixture-other/);
          assert.equal(saved.output.consulted[0]?.commit, original);
          await choose(chat, "fixture-main");
          await expect(
            chat.getByLabel("Modello per questa intervista"),
          ).toContainText("fixture-main");
          await page.reload();
          const changed = await question();
          assert.equal(changed.model, "fixture-main");
          const modelCommand = {
            action: "model",
            revision: saved.revision,
            ai: {
              provider,
              instanceId,
              revision: (await get("/api/ai")).items[0].revision,
              model: "fixture-other",
            },
          };
          await post(path, modelCommand, 409);
          await postJson(
            outsider,
            path,
            { ...modelCommand, revision: changed.revision },
            403,
          );
          await answer.fill("ANSWER_MARK");
          await button(chat, "Invia risposta").click();
          await expect(warning).toContainText("Aggiornamento disponibile");
          await button(warning, "Annulla").click();
          await expect(answer).toHaveValue("ANSWER_MARK");
          assert.equal((await read()).history.length, 0);
          await button(chat, "Invia risposta").click();
          await accept();
          await expect(title).toBeVisible();
          const done = await read();
          assert.equal(done.output?.reply.kind, "proposal");
          assert.match(done.output.reply.description, /fixture-main/);
          assert.equal(done.output.consulted[0]?.commit, original);
          assert.equal(
            (await get(root + "/repositories")).items[0].headOid,
            original,
          );
        },
      );

      await diagnostics.assertClean();
    } finally {
      await db.end();
      await outsider.dispose();
      await browser.close();
    }
  },
);
