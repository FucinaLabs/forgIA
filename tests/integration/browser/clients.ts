import assert from "node:assert/strict";
import type { Page } from "@playwright/test";
export async function verifyClientsBrowser(
  admin: Page,
  member: Page,
  base: string,
) {
  const api = admin.context().request;
  const headers = { Origin: base };
  const user = (
    await (await member.context().request.get(base + "/api/identity")).json()
  ).user;
  const client = await (
    await api.post(base + "/api/clients", {
      headers,
      data: { name: "Client manager browser", description: "" },
    })
  ).json();
  const access = await (
    await api.get(base + `/api/clients/${client.id}/access`)
  ).json();
  assert.equal(
    (
      await api.put(base + `/api/clients/${client.id}/people/${user.id}`, {
        headers,
        data: { revision: access.revision, isManager: true },
      })
    ).status(),
    200,
  );
  const projectResponse = await api.post(base + "/api/projects", {
    headers,
    data: {
      clientId: client.id,
      name: "Progetto cliente browser",
      description: "",
    },
  });
  assert.equal(projectResponse.status(), 201);
  const project = await projectResponse.json();
  const listing = await (
    await member
      .context()
      .request.get(base + "/api/clients?q=Client%20manager%20browser")
  ).json();
  assert.equal(
    listing.items.find((item: { id: string }) => item.id === client.id)
      .projectCount,
    1,
  );
  await admin.goto(base + "/clienti");
  await admin
    .getByRole("button", { name: "Nuovo cliente", exact: true })
    .click();
  const createDialog = admin.getByRole("dialog", {
    name: "Nuovo cliente",
    exact: true,
  });
  const actionAlignment = await createDialog
    .getByRole("button", { name: "Annulla", exact: true })
    .evaluate((button) => {
      const group = button.parentElement!.getBoundingClientRect();
      const last = button.getBoundingClientRect();
      return Math.abs(group.right - last.right);
    });
  assert.ok(actionAlignment < 2, "Form actions align to the right");
  await createDialog
    .getByRole("button", { name: "Annulla", exact: true })
    .click();
  const clientRow = admin
    .getByRole("row")
    .filter({ hasText: "Client manager browser" });
  await clientRow
    .getByRole("button", { name: "Progetti · Client manager browser: 1" })
    .click();
  const projectsDialog = admin.getByRole("dialog");
  await projectsDialog
    .getByRole("link", { name: "Progetto cliente browser" })
    .click();
  await admin.waitForURL(base + `/progetti/${project.id}?from=client`);
  await admin.goto(base + `/clienti/${client.id}#autorizzazioni`);
  assert.equal(
    await admin
      .getByRole("link", { name: "Autorizzazioni", exact: true })
      .count(),
    0,
  );
  assert.equal(
    (
      await member.context().request.get(base + `/api/clients/${client.id}`)
    ).status(),
    200,
  );
  const updatedAccess = await (
    await api.get(base + `/api/clients/${client.id}/access`)
  ).json();
  assert.equal(
    (
      await api.delete(base + `/api/clients/${client.id}/people/${user.id}`, {
        headers,
        data: { revision: updatedAccess.revision },
      })
    ).status(),
    200,
  );
  assert.ok(
    [403, 404].includes(
      (
        await member.context().request.get(base + `/api/clients/${client.id}`)
      ).status(),
    ),
  );
  const currentProject = await (
    await api.get(base + `/api/projects/${project.id}`)
  ).json();
  assert.equal(
    (
      await api.post(base + `/api/projects/${project.id}/delete`, {
        headers,
        data: { revision: currentProject.revision },
      })
    ).status(),
    200,
  );
  const afterTrash = await (
    await api.get(base + "/api/clients?q=Client%20manager%20browser")
  ).json();
  assert.equal(
    afterTrash.items.find((item: { id: string }) => item.id === client.id)
      .projectCount,
    1,
  );
  const projectsInTrash = await (
    await api.get(base + `/api/projects?clientId=${client.id}&state=all`)
  ).json();
  assert.ok(
    projectsInTrash.items.some(
      (item: { id: string; state: string }) =>
        item.id === project.id && item.state === "trash",
    ),
  );
  const currentClient = await (
    await api.get(base + `/api/clients/${client.id}`)
  ).json();
  assert.equal(
    (
      await api.post(base + `/api/clients/${client.id}/delete`, {
        headers,
        data: { revision: currentClient.revision },
      })
    ).status(),
    409,
  );
}
