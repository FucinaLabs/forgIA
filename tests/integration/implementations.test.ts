import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import type { ImplementationDetail } from "../../shared/schemas/implementations";
import assert from "node:assert/strict";
import test from "node:test";
import {
  chromium,
  expect,
  request,
  type APIRequestContext,
  type APIResponse,
} from "@playwright/test";
import pg from "pg";
import { totp } from "../support/totp";
import { createBrowserDiagnostics } from "../support/browser-diagnostics";
import { integrationExec } from "../support/integration-container";
import { verifyImplementationsBrowser } from "./browser/implementations";
const base = process.env.FORGIA_TEST_URL!;
const headers = { Origin: base };
const password = "Integration password! 4729";
async function json(response: APIResponse, expected = 200) {
  assert.equal(
    response.status(),
    expected,
    new URL(response.url()).pathname + " " + response.status(),
  );
  return response.json();
}
function client(api: APIRequestContext) {
  return {
    get: async (path: string) => json(await api.get(path)),
    post: async (path: string, data: unknown, status = 200) =>
      json(await api.post(path, { headers, data }), status),
  };
}
async function enroll(api: APIRequestContext, email: string) {
  const { post, get } = client(api);
  await post("/api/auth/sign-in/email", { email, password });
  const enrollment = await post("/api/auth/two-factor/enable", {
    password,
    method: "totp",
  });
  await post("/api/auth/two-factor/verify-totp", {
    code: totp(enrollment.totpURI),
  });
  return (await get("/api/identity")).user.id;
}

test(
  "implementation delivery with isolated scheduler, model and Git remotes",
  { timeout: 300000 },
  async (t) => {
    const connectionString = process.env.FORGIA_TEST_DATABASE_URL!;
    assert.equal(new URL(connectionString).pathname, "/forgia_test");
    assert.equal(new URL(base).hostname, "127.0.0.1");
    assert.match(
      process.env.FORGIA_TEST_PROJECT ?? "",
      /^forgia-identity-test-[a-f0-9-]{36}$/,
    );
    const db = new pg.Pool({
      connectionString,
      options: "-c search_path=public,organization_default",
    });
    const browser = await chromium.launch();
    const context = await browser.newContext({
      baseURL: base,
      viewport: { width: 1440, height: 1050 },
    });
    const member = await request.newContext({
      baseURL: base,
      extraHTTPHeaders: headers,
    });
    const diagnostics = createBrowserDiagnostics(base);
    await diagnostics.attach(context);
    context.setDefaultTimeout(10000);
    const page = await context.newPage();
    const api = context.request;
    const { get, post } = client(api);
    try {
      const email = "anna@example.test";
      await post(
        "/api/setup",
        {
          name: "Anna",
          email,
          password,
          instanceName: "ForgIA Test",
          bootstrapToken: "integration-only-bootstrap-token-32-characters",
        },
        201,
      );
      await enroll(api, email);
      await t.test(
        "Compose runner enrolls once, without an implicit grant or privileged mounts",
        async () => {
          const list = async () =>
            (await post("/api/admin/runners", { action: "list" })).nodes;
          await expect.poll(async () => (await list())[0]?.version).toBe(1);
          const nodes = await list();
          assert.equal(nodes.length, 1);
          assert.equal(nodes[0].enabled, false);
          assert.equal(nodes[0].online, true);
          assert.equal(nodes[0].available, false);
          integrationExec("forgia-runner", [
            "node",
            "-e",
            `
          const fs=require("node:fs"),assert=require("node:assert/strict");
          assert.notEqual(process.getuid(),0);
          assert.equal(process.env.DATABASE_URL,undefined);
          assert.equal(fs.statSync("/var/lib/forgia/node/identity.json").mode & 0o777,0o600);
          for(const path of ["/var/run/docker.sock","/var/lib/forgia/runner-ca","/var/lib/forgia/runner-bootstrap/bootstrap.json","/var/lib/forgia/impl-workspaces"])assert.equal(fs.existsSync(path),false);
          require("node:dns").lookup("database",error=>assert.ok(error));
        `,
          ]);
          await post("/api/admin/runners", {
            action: "drain",
            runnerId: nodes[0].id,
            draining: true,
          });
          assert.equal((await list())[0].draining, true);
        },
      );
      await t.test(
        "implementation list pagination, filters and detail navigation",
        () => verifyImplementationsBrowser(page, base, db),
      );
      const invited = "luca@example.test";
      const invitation = await post(
        "/api/admin/invitations",
        { email: invited, delivery: "link" },
        201,
      );
      const token = new URLSearchParams(
        new URL(invitation.link).hash.slice(1),
      ).get("token");
      await client(member).post(
        "/api/invitations/accept",
        { token, email: invited, name: "Luca", password },
        201,
      );
      const personId = await enroll(member, invited);
      const customer = await post(
        "/api/clients",
        { name: "Delivery client", description: "" },
        201,
      );
      const project = await post(
        "/api/projects",
        { clientId: customer.id, name: "Delivery project", description: "" },
        201,
      );
      const root = "/api/projects/" + project.id;
      const list = root + "/implementations";
      assert.equal((await member.get(list)).status(), 403);
      await post(root + "/people/add", {
        revision: (await get(root)).revision,
        personId,
      });
      assert.equal((await member.get(list)).status(), 403);
      const settings = list + "/settings";
      assert.equal(
        (
          await member.put(settings, {
            data: {
              revision: 0,
              timeoutMs: 60000,
              maxReviewCycles: 1,
              workspaceRetentionDays: 0,
              artifactRetentionPushedDays: 0,
              artifactRetentionUnpushedDays: 0,
            },
          })
        ).status(),
        403,
      );
      await post(root + "/admin", {
        revision: (await get(root)).accessRevision,
        personId,
        isProjectAdmin: true,
      });
      const provider = "openai-compatible";
      await post("/api/ai", {
        action: "connectKey",
        provider,
        apiKey: "fixture-implementation",
        baseUrl: "http://model:8080/v1",
      });
      const { instanceId, revision } = (await get("/api/ai")).items[0];
      await post("/api/ai", {
        action: "configure",
        provider,
        model: "fixture-main",
        instanceId,
        revision,
        isDefault: true,
      });
      const system = await post("/api/ticketing/systems", {
        name: "Delivery tickets",
        provider: "redmine",
        url: "https://git-fixture:9443/redmine/interviews",
      });
      await post("/api/ticketing/systems/" + system.id, {
        action: "credential",
        key: "fixture-redmine-admin",
      });
      await post(root + "/ticketing", {
        systemId: system.id,
        externalProject: "7",
      });
      for (const id of ["a", "b"]) {
        await post(root + "/repositories", {
          name: "Delivery " + id.toUpperCase(),
          url: "https://git-fixture:9443/delivery-" + id + ".git",
          visibility: id === "a" ? "public" : "private",
          username: id === "a" ? "" : "fixture",
          token: id === "a" ? "" : "fixture-git-token",
          credentialMode: "temporary",
          referenceBranch: "main",
        });
      }
      for (const path of ["/api/admin", root])
        await post(
          path + "/knowledge",
          {
            title: "Delivery rules",
            category: "conventions",
            content: "Delivery conventions",
            enabled: true,
          },
          201,
        );
      await page.goto("/projects/" + project.id + "#implementations");
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      const modal = page.getByRole("dialog");
      await t.test(
        "edited numeric settings persist and invalid or stale values cannot overwrite them",
        async () => {
          await button("Impostazioni").click();
          const fields = modal.getByRole("spinbutton");
          const values = ["10", "4", "1", "2", "3"];
          for (const [index, value] of values.entries())
            await fields.nth(index).fill(value);
          await button("Salva impostazioni").click();
          await expect(modal).toHaveCount(0);
          const saved = await get(settings);
          assert.deepEqual(saved.overrides, {
            timeoutMs: 600000,
            maxReviewCycles: 4,
            workspaceRetentionDays: 1,
            artifactRetentionPushedDays: 2,
            artifactRetentionUnpushedDays: 3,
          });
          assert.equal(
            (
              await api.put(settings, {
                headers,
                data: { revision: 0, ...saved.overrides },
              })
            ).status(),
            409,
          );
          await page.reload();
          await button("Impostazioni").click();
          for (const [index, value] of values.entries())
            await expect(fields.nth(index)).toHaveValue(value);
          await fields.nth(1).fill("21");
          await button("Salva impostazioni").click();
          assert.ok(
            await fields
              .nth(1)
              .evaluate(
                (element: HTMLInputElement) => element.validity.rangeOverflow,
              ),
          );
          await button("Annulla").click();
          assert.deepEqual((await get(settings)).overrides, saved.overrides);
        },
      );
      await button("Nuova implementazione").click();
      await modal.getByPlaceholder("Inserisci ID ticket").fill("1");
      for (const name of ["Delivery A", "Delivery B"]) {
        const box = modal
          .locator("label")
          .filter({ hasText: name })
          .getByRole("checkbox");
        if ((await box.getAttribute("aria-checked")) === "false")
          await box.click();
      }
      const credentials = async (token: string) => {
        await page.getByPlaceholder("Utente Git").fill("fixture");
        await page.getByPlaceholder("Token temporaneo").fill(token);
      };
      await credentials("fixture-git-token");
      await modal
        .getByPlaceholder("forgia/ticket-123-...")
        .fill("delivery/conflict");
      await modal.getByLabel(/Istruzioni aggiuntive/).fill("Initial delivery");
      await modal.getByText("Includi knowledge organizzazione").click();
      await button("Override modelli per ruolo (opzionale)").click();
      await modal.getByLabel("coder", { exact: true }).click();
      await page.getByRole("option", { name: /Coder fixture/ }).click();
      await button("Timeout e retention per questo job (opzionale)").click();
      await modal.getByPlaceholder("1–480").fill("5");
      const fixture = (...args: string[]) =>
        integrationExec("git-fixture", args).toString().trim();
      fixture("touch", "/tmp/hold-preparation");
      const create = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" && new URL(r.url()).pathname === list,
      );
      await button("Avvia implementazione").click();
      const response = await create;
      assert.equal(response.status(), 200);
      const id = (await response.json()).id;
      const path = list + "/" + id;
      await expect
        .poll(async () => (await get(path)).preparedRepositories, {
          timeout: 20000,
        })
        .toBe(1);
      // Cancellation is asynchronous. Wait for the lease to be released
      // before submitting a fresh resume with the rotated credential.
      await button("Annulla").click();
      await expect
        .poll(
          async () => {
            const current = await get(path);
            return [
              current.state,
              current.activeJob?.state,
              !!current.activeJob?.finishedAt,
            ];
          },
          { timeout: 15000 },
        )
        .toEqual(["cancelled", "cancelled", true]);
      fixture("unlink", "/tmp/hold-preparation");
      await page.reload();
      await page.getByRole("button", { name: /1 · / }).click();
      fixture("touch", "/tmp/rotated-token");
      await credentials("fixture-git-token");
      await button("Riprendi").click();
      await expect
        .poll(async () => (await get(path)).lastErrorCode, { timeout: 15000 })
        .toBe("git-auth");
      await page.reload();
      await page.getByRole("button", { name: /1 · / }).click();
      await expect(page.getByPlaceholder("Token temporaneo")).toHaveValue("");
      await credentials("fixture-rotated-token");
      await button("Riprendi").click();
      await expect(button("Approva e push")).toBeVisible({ timeout: 40000 });
      const detail = async (): Promise<ImplementationDetail> => get(path);
      const command = async (label: string) => {
        const result = page.waitForResponse(
          (r) =>
            r.request().method() === "POST" &&
            new URL(r.url()).pathname === path,
        );
        await button(label).click();
        const response = await result;
        assert.equal(response.status(), 200, label + " " + response.status());
        return response.json();
      };
      const org = (
        await db.query(
          "SELECT organization_id FROM public.forgia_implementation_job WHERE implementation_id=$1 LIMIT 1",
          [id],
        )
      ).rows[0].organization_id;
      const workspace =
        "/var/lib/forgia/impl-workspaces/" + org + "/" + project.id + "/" + id;
      const files = "/var/lib/forgia/files/implementations/" + org + "/" + id;
      async function versions() {
        const rows = await db.query(
          "SELECT id,repository_id,workspace_generation,workspace_resource,diff_artifact_id FROM forgia_implementation_repo WHERE implementation_id=$1 ORDER BY id",
          [id],
        );
        assert.equal(rows.rowCount, 2);
        return rows.rows.flatMap((r) => {
          assert.ok(r.workspace_generation && r.diff_artifact_id);
          const base = r.workspace_resource
            ? workspace + "/resources/" + r.workspace_resource
            : workspace;
          return [
            base +
              "/versions/" +
              r.workspace_generation +
              "/" +
              r.repository_id,
            files + "/diff-" + r.id + "-" + r.diff_artifact_id + ".enc",
          ];
        });
      }
      // Block a real writer before commit, start exactly one HTTP read, then
      // release the writer once the read is waiting on it (or already returned).
      async function concurrentDiff(
        phase: "followup" | "expiry",
        url: string,
        start: () => Promise<unknown>,
      ) {
        const condition =
          phase === "followup"
            ? "OLD.workspace_generation IS DISTINCT FROM NEW.workspace_generation"
            : "OLD.has_diff_artifact AND NOT NEW.has_diff_artifact";
        const gate = await db.connect();
        await gate.query(`
          CREATE FUNCTION organization_default.hold_diff_change() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN PERFORM pg_advisory_xact_lock(75431892); RETURN NEW; END $$;
          CREATE TRIGGER hold_diff_change BEFORE UPDATE ON forgia_implementation_repo
          FOR EACH ROW WHEN (${condition})
          EXECUTE FUNCTION organization_default.hold_diff_change();
          SELECT pg_advisory_lock(75431892);
        `);
        try {
          await start();
          const blockers = async () =>
            (
              await gate.query(
                "SELECT pid FROM pg_locks WHERE locktype='advisory' AND objid=75431892 AND NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))",
              )
            ).rows;
          await expect
            .poll(async () => (await blockers()).length, { timeout: 75000 })
            .toBe(1);
          const writer = (await blockers())[0].pid;
          let finished = false;
          const download = api.get(url).then((response) => {
            finished = true;
            return response;
          });
          await expect
            .poll(
              async () =>
                finished ||
                !!(
                  await gate.query(
                    "SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))",
                    [writer],
                  )
                ).rowCount,
            )
            .toBe(true);
          await gate.query("SELECT pg_advisory_unlock(75431892)");
          return await download;
        } finally {
          await gate
            .query("SELECT pg_advisory_unlock_all()")
            .finally(() => gate.release());
          await db.query(
            "DROP TRIGGER hold_diff_change ON forgia_implementation_repo; DROP FUNCTION organization_default.hold_diff_change()",
          );
        }
      }
      const previousVersions = await versions();
      const initial = await detail();
      assert.equal(initial.state, "ready_for_review");
      assert.equal(initial.maxReviewCycles, 4);
      assert.equal(initial.timeoutMs, 300000);
      assert.equal(initial.workspaceRetentionDays, 1);
      assert.equal(initial.defaultModel, "fixture-main");
      assert.equal(initial.roleModels.coder?.model, "fixture-coder");
      assert.equal(initial.useOrganizationKnowledge, false);
      assert.equal(initial.useProjectKnowledge, true);
      assert.equal(initial.ticketSnapshot.title, "Existing fixture ticket");
      assert.equal(initial.repositories.length, 2);
      assert.doesNotMatch(
        JSON.stringify(initial),
        /fixture-rotated-token|fixture-git-token|fixture-implementation/,
      );
      const asOther = client(member);
      assert.equal((await asOther.get(path)).isOwner, false);
      const rename = { action: "updateBranch", branchName: "delivery/review" };
      const followup = { action: "followup", message: "Second delivery" };
      const publish = { action: "push", confirmed: true };
      for (const action of [
        followup,
        rename,
        publish,
        { action: "delete" },
        { action: "resume" },
        { action: "cancel" },
      ]) {
        await asOther.post(
          path,
          { ...action, revision: initial.revision },
          403,
        );
      }
      await post(
        path,
        { ...rename, branchName: "bad..branch", revision: initial.revision },
        400,
      );
      await post(
        path,
        { ...publish, confirmed: false, revision: initial.revision },
        400,
      );
      assert.equal((await detail()).revision, initial.revision);
      await expect(
        page.getByText("Controllo patch Git superato", { exact: true }),
      ).toHaveCount(2);
      await expect(page.getByText("Approvata", { exact: true })).toBeVisible();
      await page.getByPlaceholder(/Richiedi correzioni/).fill(followup.message);
      const live = await json(
        await concurrentDiff(
          "followup",
          path + "/diff?repositoryId=" + initial.repositories[0]!.repositoryId,
          () => command("Invia al supervisore"),
        ),
      );
      await post(path, { ...followup, revision: initial.revision }, 409);
      await expect
        .poll(async () => (await detail()).state, { timeout: 40000 })
        .toBe("ready_for_review");
      const reopen = async () => {
        await page.reload();
        await page
          .getByRole("button", { name: /1 · Existing fixture ticket/ })
          .click();
      };
      await reopen();
      await t.test(
        "follow-up retires only superseded workspaces and patches",
        async () => {
          const current = await versions();
          integrationExec("forgia", [
            "node",
            "-e",
            `
          const fs=require('node:fs');
          const [old,active]=JSON.parse(process.argv[1]);
          if (old.some(p=>fs.existsSync(p)) || active.some(p=>!fs.existsSync(p))) process.exit(1);
        `,
            JSON.stringify([previousVersions, current]),
          ]);
        },
      );
      const reviewed = await detail();
      assert.equal(
        reviewed.messages.filter((m) => m.kind === "followup").length,
        1,
      );
      assert.equal(reviewed.latestReview?.verdict, "approved");
      for (const [index, repo] of reviewed.repositories.entries()) {
        const stats = repo.diffStats!;
        assert.notEqual(
          stats.reviewTree,
          initial.repositories[index]!.diffStats?.reviewTree,
        );
        assert.equal(stats.patchCheck?.status, "passed");
        assert.equal(stats.patchCheck?.tree, stats.reviewTree);
        const url = path + "/diff?repositoryId=" + repo.repositoryId;
        const { diff } = await get(url);
        if (index === 0) {
          assert.equal(live.diff, diff);
          assert.equal(live.stats.diffDigest, stats.diffDigest);
        }
        assert.equal((await asOther.get(url)).diff, diff);
        assert.equal(
          createHash("sha256").update(diff).digest("hex"),
          stats.diffDigest,
        );
        assert.match(
          diff,
          /fixture-coder.*Existing fixture ticket.*Initial delivery.*Second delivery.*project/,
        );
        assert.doesNotMatch(diff, /organization|fixture-git-token/);
        await button(repo.repositoryName).click();
        await expect(
          page.locator("pre").filter({ hasText: "delivery.txt" }),
        ).toHaveText(diff);
        const download = page.waitForEvent("download");
        await page
          .getByRole("link", { name: "Patch", exact: true })
          .nth(index)
          .click();
        const patch = await download;
        assert.equal(
          patch.suggestedFilename(),
          repo.repositoryName.replace(" ", "-") + ".patch",
        );
        assert.deepEqual(await readFile(await patch.path()), Buffer.from(diff));
      }
      const reopenWithoutToken = async (label: string) => {
        await button(label).click();
        await credentials("cancelled-token");
        await modal.getByRole("button", { name: "Annulla" }).click();
        await expect(modal).toHaveCount(0);
        await button(label).click();
        await expect(modal.getByPlaceholder("Token temporaneo")).toHaveValue(
          "",
        );
      };
      await t.test("cancelling push clears the transient Git token", () =>
        reopenWithoutToken("Approva e push"),
      );
      const git = (repo: string, ...args: string[]) =>
        fixture(
          "git",
          "--git-dir=/tmp/git-fixtures/delivery-" + repo + ".git",
          ...args,
        );
      const commitMessage = "Publish reviewed delivery";
      const confirm = async () => {
        await modal.getByLabel("Messaggio di commit").fill(commitMessage);
        await credentials("fixture-rotated-token");
        const result = await command("Conferma e push");
        await expect(modal).toHaveCount(0);
        return result;
      };
      git("a", "update-ref", "refs/heads/delivery/conflict", "refs/heads/main");
      const conflict = await confirm();
      assert.equal(conflict.lastErrorCode, "git-branch-exists");
      assert.equal(conflict.state, "ready_for_review");
      assert.equal(
        git("a", "rev-parse", "delivery/conflict"),
        git("a", "rev-parse", "main"),
      );
      assert.equal(git("b", "branch", "--list", "delivery/conflict"), "");
      await reopen();
      await expect(page.getByText(/Il branch esiste già/)).toBeVisible();
      await button("Rinomina branch").click();
      await modal.getByLabel("Nuovo nome branch").fill(rename.branchName);
      await command("Salva");
      await reopen();
      const ready = await detail();
      assert.equal(ready.branchName, rename.branchName);
      await expect(
        page.getByText("Branch condiviso: " + rename.branchName),
      ).toBeVisible();
      fixture("touch", "/tmp/drop-reply");
      await button("Approva e push").click();
      // Block Git discovery on B while A is being recorded. Another browser
      // tab cannot start a second push or delete the in-flight delivery.
      fixture("touch", "/tmp/hold-preparation");
      const publishing = confirm();
      try {
        await expect
          .poll(async () => (await detail()).state, { timeout: 10000 })
          .toBe("pushing");
        await post(path, { ...publish, revision: ready.revision }, 409);
        await post(
          path,
          { action: "delete", revision: (await detail()).revision },
          409,
        );
      } finally {
        fixture("unlink", "/tmp/hold-preparation");
      }
      const uncertain: ImplementationDetail = await publishing;
      assert.equal(uncertain.state, "uncertain");
      assert.deepEqual(
        uncertain.repositories.map((r) => r.pushState),
        ["pushed", "uncertain"],
      );
      const commits = reviewed.repositories.map((repo, i) => {
        const remote = i ? "b" : "a";
        const branch = rename.branchName;
        assert.equal(git(remote, "rev-parse", "main"), repo.baseCommit);
        assert.equal(git(remote, "rev-parse", branch + "^"), repo.baseCommit);
        assert.equal(
          git(remote, "rev-parse", branch + "^{tree}"),
          repo.diffStats?.reviewTree,
        );
        assert.equal(
          git(remote, "log", "-1", "--format=%s", branch),
          commitMessage,
        );
        assert.equal(
          git(remote, "show", branch + ":delivery.txt"),
          repo.repositoryName +
            " | fixture-coder | Existing fixture ticket | Initial delivery Second delivery | project",
        );
        return git(remote, "rev-parse", branch);
      });
      assert.equal(uncertain.pendingPush?.commitSha, commits[1]);
      await post(path, { ...publish, revision: uncertain.revision }, 409);
      await asOther.post(
        path,
        {
          action: "reconcile",
          repositoryId: uncertain.pendingPush!.repositoryId,
          outcome: "pushed",
          revision: uncertain.revision,
        },
        403,
      );
      await reopen();
      await expect(button("Riconcilia")).toBeVisible();
      await expect(button("Approva e push")).toHaveCount(0);
      await expect(button("Rinomina branch")).toHaveCount(0);
      await t.test(
        "cancelling reconciliation clears the transient Git token",
        () => reopenWithoutToken("Riconcilia"),
      );
      // A ref with the expected name but a different commit is not a receipt.
      const repositoryId = uncertain.pendingPush!.repositoryId;
      const ref = "refs/heads/" + rename.branchName;
      git("b", "update-ref", ref, "refs/heads/main", commits[1]!);
      await post(
        path,
        {
          action: "reconcile",
          revision: uncertain.revision,
          repositoryId,
          outcome: "pushed",
          gitToken: {
            repositoryId,
            username: "fixture",
            token: "fixture-rotated-token",
          },
        },
        409,
      );
      assert.equal((await detail()).state, "uncertain");
      git("b", "update-ref", ref, commits[1]!, "refs/heads/main");
      await credentials("fixture-rotated-token");
      await command("Conferma riconciliazione");
      await reopen();
      const published = await detail();
      assert.equal(published.state, "pushed");
      assert.equal(published.pendingPush, null);
      assert.deepEqual(
        published.repositories.map((r) => r.pushedCommit),
        commits,
      );
      assert.deepEqual(fixture("cat", "/tmp/receive-log").split("\n"), [
        "/delivery-a.git/git-receive-pack",
        "/delivery-b.git/git-receive-pack",
      ]);
      assert.ok(published.workspaceExpireAt && published.artifactsExpireAt);
      integrationExec("forgia", ["test", "-d", workspace]);
      const expiry = await db.query(
        "SELECT workspace_expire_at,artifacts_expire_at FROM forgia_implementation WHERE id=$1",
        [id],
      );
      assert.equal(
        +expiry.rows[0].artifacts_expire_at -
          +expiry.rows[0].workspace_expire_at,
        86400000,
      );
      // Bring the isolated database deadlines forward. Let production housekeeping
      // expire the actual workspace, encrypted artifacts and runtime session.
      await t.test(
        "a download racing artifact expiry observes 410, never a dangling file",
        async () => {
          const url =
            path +
            "/diff?repositoryId=" +
            published.repositories[0]!.repositoryId +
            "&download=1";
          assert.equal((await api.get(url)).status(), 200);
          const retired = await concurrentDiff("expiry", url, async () => {
            await db.query(
              "UPDATE forgia_implementation SET workspace_expire_at=now(),artifacts_expire_at=now() WHERE id=$1",
              [id],
            );
            await db.query(
              "UPDATE public.forgia_housekeeping SET due_at=now(),revision=revision+1",
            );
            await db.query(
              "UPDATE public.forgia_periodic SET next_run=now() WHERE task='housekeeping'",
            );
          });
          assert.equal(retired.status(), 410);
        },
      );
      await expect
        .poll(async () => (await detail()).workspaceStatus, {
          timeout: 75000,
          intervals: [500, 1000, 2000],
        })
        .toBe("cleaned");
      integrationExec("forgia", ["test", "!", "-e", workspace]);
      assert.equal(
        (
          await db.query(
            "SELECT 1 FROM forgia_implementation_cleanup WHERE implementation_id=$1",
            [id],
          )
        ).rowCount,
        0,
      );
      await reopen();
      for (const repo of published.repositories) {
        assert.equal(
          (
            await api.get(
              path + "/diff?repositoryId=" + repo.repositoryId + "&download=1",
            )
          ).status(),
          410,
        );
      }
      await expect(
        page.getByRole("link", { name: "Patch", exact: true }),
      ).toHaveCount(0);
      await button("Elimina").click();
      const remove = modal.getByRole("button", {
        name: "Elimina",
        exact: true,
      });
      await expect(remove).toBeDisabled();
      await modal.getByPlaceholder("Digita ELIMINA").fill("ELIMINA");
      await remove.click();
      await expect(button("Nuova implementazione")).toBeVisible();
      await page.reload();
      await expect(
        page.getByText("Nessuna implementazione avviata su questo progetto."),
      ).toBeVisible();
      assert.equal((await api.get(path)).status(), 404);
      assert.deepEqual(
        ["a", "b"].map((r) => git(r, "rev-parse", rename.branchName)),
        commits,
      );
      // Exercise normal publication on the other ticket adapters, using the
      // same Git origin, independent branch names and the default model.
      for (const [provider, externalProject] of [
        ["gitlab", "71"],
        ["github", "fixture/github-repo"],
        ["jira", "10000"],
      ] as const) {
        await t.test(provider + " ticket to Git through the UI", async () => {
          const jira = provider === "jira";
          const name = "Delivery " + provider;
          const url = jira
            ? "https://forgia-fixture.atlassian.net"
            : "https://git-fixture:9443/" + provider + "/interviews";
          const system = await post("/api/ticketing/systems", {
            name,
            provider,
            url,
          });
          const systemPath = "/api/ticketing/systems/" + system.id;
          if (jira) {
            const login = await post(systemPath, { action: "jira-login" });
            const state = new URL(login.url).searchParams.get("state");
            const callback = await api.get(
              "/api/ticketing/jira/callback?state=" +
                state +
                "&code=jira-admin",
              { maxRedirects: 0 },
            );
            assert.equal(callback.status(), 303);
          } else
            await post(systemPath, {
              action: "credential",
              key: "fixture-" + provider + "-admin",
            });
          const connection = await post(root + "/ticketing", {
            systemId: system.id,
            externalProject,
            ...(jira ? { issueTypeId: "10001" } : {}),
          });
          await page.goto("/projects/" + project.id + "#implementations");
          await button("Nuova implementazione").click();
          await modal.getByLabel("Sistema ticketing").click();
          await page
            .getByRole("option", { name: new RegExp(provider + " · ", "i") })
            .click();
          const branch = "delivery/" + provider;
          await modal
            .getByPlaceholder("Inserisci ID ticket")
            .fill(jira ? "FIX-1" : "1");
          await modal.getByPlaceholder("forgia/ticket-123-...").fill(branch);
          const created = page.waitForResponse(
            (r) =>
              r.request().method() === "POST" &&
              new URL(r.url()).pathname === list,
          );
          await button("Avvia implementazione").click();
          const result = await created;
          assert.equal(result.status(), 200);
          const row = await result.json();
          assert.equal(row.connectionId, connection.id);
          const title = jira ? "Jira fixture 1" : "Existing fixture ticket";
          assert.equal(row.ticketSnapshot.title, title);
          const jobPath = list + "/" + row.id;
          const badPatch = provider === "gitlab";
          if (badPatch) {
            await expect(
              page.getByText("Controllo patch Git fallito", { exact: true }),
            ).toBeVisible({ timeout: 40000 });
            await expect(button("Approva e push")).toHaveCount(0);
            const blocked = await get(jobPath);
            assert.equal(blocked.lastErrorCode, "patch-check-failed");
            assert.equal(
              blocked.repositories[0].diffStats.patchCheck.status,
              "failed",
            );
            assert.equal(git("a", "branch", "--list", branch), "");
            await post(
              jobPath,
              { ...publish, revision: blocked.revision },
              409,
            );
            await page
              .getByPlaceholder(/Richiedi correzioni/)
              .fill("Remove trailing whitespace");
            await button("Invia al supervisore").click();
          }
          await expect(button("Approva e push")).toBeVisible({
            timeout: 40000,
          });
          const before = await get(jobPath);
          assert.equal(before.repositories.length, 1);
          assert.equal(before.defaultModel, "fixture-main");
          await button("Approva e push").click();
          await modal
            .getByLabel("Messaggio di commit")
            .fill("Publish " + provider);
          await button("Conferma e push").click();
          await expect(modal).toHaveCount(0, { timeout: 15000 });
          await page.reload();
          const after = await get(jobPath);
          assert.equal(after.state, "pushed");
          assert.equal(
            after.repositories[0].pushedCommit,
            git("a", "rev-parse", branch),
          );
          assert.equal(
            before.repositories[0].diffStats.reviewTree,
            git("a", "rev-parse", branch + "^{tree}"),
          );
          assert.equal(
            git("a", "show", branch + ":delivery.txt"),
            "Delivery A | fixture-main | " +
              title +
              " | Implementa il ticket: " +
              title +
              (badPatch ? " Remove trailing whitespace" : "") +
              " | project | organization",
          );
        });
      }
      await t.test(
        "runner authorization is explicit and revocation survives an offline node",
        async () => {
          const path = "/api/admin/runners";
          const invite = { action: "invite", name: "offline" };
          assert.equal(
            (await member.post(path, { data: invite })).status(),
            403,
          );
          assert.equal((await api.post(path, { data: invite })).status(), 403);
          const response = await api.post(path, { headers, data: invite });
          const registration = await json(response);
          assert.equal(response.headers()["cache-control"], "no-store");
          assert.ok(registration.token && registration.ca);
          const { runnerId } = registration;
          const read = async () => {
            const { nodes } = await post(path, { action: "list" });
            assert.ok(!JSON.stringify(nodes).includes(registration.token));
            return nodes.find((row: { id: string }) => row.id === runnerId);
          };
          assert.equal((await read()).enabled, false);
          const authorize = { action: "authorize", runnerId, enabled: true };
          await post(path, authorize);
          assert.equal((await read()).enabled, true);
          await post(path, { action: "revoke", runnerId });
          const revoked = await read();
          assert.ok(revoked.revoked_at && !revoked.enabled && !revoked.online);
          await post(path, authorize, 404);
        },
      );
      await diagnostics.assertClean();
    } finally {
      await member.dispose();
      await browser.close();
      await db.end();
    }
  },
);
