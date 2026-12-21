import assert from "node:assert/strict";
import { expect, type Page, type APIRequestContext } from "@playwright/test";
import {
  button,
  choose,
  dialog,
  read,
  post,
  submit,
  headers,
  expectStatus,
} from "./resource-actions";

export async function verifyManagers(
  api: APIRequestContext,
  other: APIRequestContext,
  member: APIRequestContext,
  personId: string,
  email: string,
  clientId: string,
  project: string,
) {
  const url = "/api/clients/" + clientId;
  const people = url + "/people";
  const target = people + "/" + personId;
  const access = () => read(other, url + "/access");
  const lookup = async (address: string) =>
    (await post(api, people + "/lookup", { email: address })).person;
  assert.equal((await lookup(email.toUpperCase())).id, personId);
  assert.equal(await lookup("missing@example.test"), null);
  assert.deepEqual(
    (await post(api, people + "/search", { q: " INGA@" })).items.map(
      (x: { id: string }) => x.id,
    ),
    [personId],
  );
  await post(api, people + "/search", { q: "in" }, 400);
  const { revision } = await access();
  const roles = "/api/admin/people/" + personId + "/roles";
  const old = (await read(api, roles)).assignments;
  const grant = (actor: APIRequestContext) =>
    actor.put(target, { headers, data: { revision, isManager: true } });
  const replies = await Promise.all([grant(api), grant(other)]);
  assert.deepEqual(replies.map((r) => r.status()).sort(), [200, 409]);
  const after = await access();
  assert.equal(after.revision, revision + 1);
  assert.equal(
    after.people.filter(
      (p: { id: string; isManager: boolean }) =>
        p.id === personId && p.isManager,
    ).length,
    1,
  );
  assert.deepEqual((await read(api, roles)).assignments.clientIds, [clientId]);
  await expectStatus(await other.put(roles, { headers, data: old }), 409);
  assert.ok(
    (await read(member, project)).capabilities.includes("project.update"),
  );
  await expectStatus(
    await member.delete(target, {
      headers,
      data: { revision: after.revision },
    }),
    403,
  );
  await expectStatus(
    await api.delete(target, { headers, data: { revision } }),
    409,
  );
  await expectStatus(
    await other.delete(target, { headers, data: { revision: after.revision } }),
    200,
  );
  assert.deepEqual((await read(api, roles)).assignments.clientIds, []);
  assert.equal((await access()).revision, revision + 2);
  assert.ok([403, 404].includes((await member.get(project)).status()));
  assert.ok(
    [403, 404].includes(
      (
        await member.post(people + "/lookup", { headers, data: { email } })
      ).status(),
    ),
  );
}

export async function verifyParticipants(
  page: Page,
  member: APIRequestContext,
  personId: string,
  email: string,
  path: string,
) {
  const api = page.request;
  await page.goto(path.slice(4) + "#participants");
  const before = await read(api, path);
  await button(page, "Aggiungi partecipante").click();
  const modal = dialog(page, "Aggiungi partecipante");
  const input = modal.getByLabel("Email della persona", { exact: true });
  const find = async (value: string) => {
    await input.fill(value);
    await submit(
      page,
      button(modal, "Cerca persona"),
      "POST",
      path + "/people/lookup",
    );
  };
  await find("missing@example.test");
  await expect(
    modal.getByText("Nessun account con questa email."),
  ).toBeVisible();
  await find(email);
  const add = button(modal, "Aggiungi al progetto");
  await expect(add).toBeVisible();
  await input.fill("different@example.test");
  await expect(add).toHaveCount(0);
  await find(email);
  await submit(page, add, "POST", path + "/people/add");
  await expect(modal).toHaveCount(0);
  const row = page.getByRole("row").filter({ hasText: email });
  await expect(row).toContainText("Partecipante");
  await page.reload();
  await expect(row).toContainText("Partecipante");
  assert.deepEqual((await read(member, path)).capabilities, []);
  await post(member, path + "/people/lookup", { email }, 403);
  await post(
    api,
    path + "/people/add",
    { personId, revision: before.revision },
    409,
  );
  await post(
    api,
    path + "/people/add",
    { personId, revision: (await read(api, path)).revision },
    409,
  );
  await choose(page, "Stato", "Esclusi");
  await expect(row).toHaveCount(0);
  await choose(page, "Stato", "Attivi");
  await expect(row).toBeVisible();
  await choose(page, "Ruolo", "Amministratore");
  await expect(row).toHaveCount(0);
  await choose(page, "Ruolo", "Partecipante");
  await expect(row).toBeVisible();
  const search = page.getByLabel("Cerca nella tabella", { exact: true });
  await search.fill("missing");
  await expect(row).toHaveCount(0);
  await search.fill(email);
  await expect(row).toBeVisible();
}

export async function verifyProjectAdmin(
  page: Page,
  member: APIRequestContext,
  personId: string,
  path: string,
) {
  const api = page.request;
  await page.goto(path.slice(4) + "#participants");
  await page.reload();
  const revision = (await read(api, path)).accessRevision;
  await post(
    member,
    path + "/admin",
    { revision, personId, isProjectAdmin: true },
    403,
  );
  for (const grant of [true, false]) {
    const label = grant ? "Nomina" : "Revoca";
    const action = button(page, label + " amministratore Inga");
    const title = label + " amministratore del progetto";
    const modal = dialog(page, title);
    await action.click();
    await button(modal, "Annulla").click();
    assert.equal((await read(member, path)).isProjectAdmin, !grant);
    await action.click();
    await submit(page, button(modal, title), "POST", path + "/admin");
    await expect(modal).toHaveCount(0);
    await page.reload();
    await expect(
      button(page, (grant ? "Revoca" : "Nomina") + " amministratore Inga"),
    ).toBeVisible();
    const effective = await read(member, path);
    assert.equal(effective.isProjectAdmin, grant);
    assert.equal(effective.capabilities.includes("project.update"), grant);
    const input = {
      name: effective.name,
      description: grant ? "By project admin" : "Denied",
      revision: effective.revision,
    };
    await expectStatus(
      await member.patch(path, { headers, data: input }),
      grant ? 200 : 403,
    );
    assert.equal((await read(api, path)).description, "By project admin");
    if (grant)
      await post(
        api,
        path + "/admin",
        { revision, personId, isProjectAdmin: false },
        409,
      );
  }
}

export async function verifyManagerEditor(
  page: Page,
  member: APIRequestContext,
  personId: string,
  email: string,
  clientId: string,
  path: string,
) {
  await page.goto("/users");
  const row = page.getByRole("row").filter({ hasText: email });
  const editor = page.getByRole("dialog", { name: /Ruoli di/ });
  const roles = "/api/admin/people/" + personId + "/roles";
  for (const grant of [true, false]) {
    await button(row, "Ruoli").click();
    await choose(page, "Ruoli assegnati", "Gestore cliente");
    await page.keyboard.press("Escape");
    if (grant) {
      await choose(page, "Clienti gestiti", "Orbit");
      await page.keyboard.press("Escape");
    } else await expect(button(editor, "Clienti gestiti")).toHaveCount(0);
    await button(editor, "Salva ruoli").click();
    await submit(
      page,
      button(
        dialog(page, "Confermare le modifiche ai ruoli?"),
        "Conferma modifica",
      ),
      "PUT",
      roles,
    );
    await expect(editor).toHaveCount(0);
    await page.reload();
    assert.deepEqual(
      (await read(page.request, roles)).assignments.clientIds,
      grant ? [clientId] : [],
    );
    if (grant)
      assert.ok(
        (await read(member, path)).capabilities.includes("project.update"),
      );
    else assert.equal((await member.get(path)).status(), 403);
    await expect(row).toBeVisible();
  }
}
