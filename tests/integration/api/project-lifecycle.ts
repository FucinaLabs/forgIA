import assert from "node:assert/strict";
import type { APIRequestContext, APIResponse } from "@playwright/test";
import type { ProjectRecord } from "../../../shared/types/projects";

async function json(response: APIResponse, status = 200) {
  assert.equal(response.status(), status, await response.text());
  return response.json();
}

export async function verifyProjectLifecycle(
  admin: APIRequestContext,
  member: APIRequestContext,
  anonymous: APIRequestContext,
  stale: APIRequestContext,
  memberId: string,
) {
  const client = async (name: string) =>
    json(
      await admin.post("/api/clients", { data: { name, description: "" } }),
      201,
    );
  const from = await client("Lifecycle source");
  const to = await client("Lifecycle target");
  const project = await json(
    await admin.post("/api/projects", {
      data: {
        clientId: from.id,
        name: "Lifecycle project",
        description: "kept through transfer",
      },
    }),
    201,
  );
  const path = "/api/projects/" + project.id;
  const read = async (): Promise<ProjectRecord> => json(await admin.get(path));
  let current = await read();
  const post = (actor: APIRequestContext, command: string, data: object = {}) =>
    actor.post(path + "/" + command, {
      data: { revision: current.revision, ...data },
    });
  async function change(command: string, data: object = {}) {
    const before = current.revision;
    assert.deepEqual(await json(await post(admin, command, data)), {
      updated: true,
    });
    current = await read();
    assert.equal(current.id, project.id);
    assert.ok(current.revision > before);
  }
  const favorite = { type: "project", id: project.id, favorite: true };
  const mark = (actor: APIRequestContext) =>
    actor.put("/api/favorites", { data: favorite });
  assert.equal((await mark(anonymous)).status(), 401);
  assert.equal((await mark(member)).status(), 404);
  await change("people/add", { personId: memberId });
  assert.equal((await member.get(path)).status(), 200);
  const fields = {
    name: "Changed",
    description: "",
    revision: (await json(await admin.get("/api/clients/" + from.id))).revision,
  };
  assert.equal(
    (await member.patch("/api/clients/" + from.id, { data: fields })).status(),
    403,
  );
  const reset = { capabilityId: "project.update" };
  for (const [actor, status] of [
    [anonymous, 401],
    [stale, 403],
    [member, 410],
    [admin, 410],
  ] as const) {
    assert.equal((await actor.get(path + "/access")).status(), status);
    assert.equal((await post(actor, "self-reset", reset)).status(), status);
  }
  assert.equal(
    (await post(member, "self-reset", { capabilityId: "unknown" })).status(),
    400,
  );
  assert.equal(
    (await post(member, "people/exclude", { personId: memberId })).status(),
    403,
  );
  const target = { clientId: to.id };
  assert.equal((await post(member, "transfer", target)).status(), 403);
  assert.equal((await post(member, "archive")).status(), 403);
  assert.equal(
    (await post(admin, "transfer", { clientId: from.id })).status(),
    409,
  );
  assert.deepEqual(await read(), current);
  const previous = current.revision;
  await change("transfer", target);
  assert.equal(current.clientId, to.id);
  assert.equal(current.clientName, "Lifecycle target");
  assert.equal(current.description, "kept through transfer");
  assert.equal((await json(await member.get(path))).participant, true);
  for (const [clientId, count] of [
    [from.id, 0],
    [to.id, 1],
  ] as const) {
    const list = await json(
      await admin.get("/api/projects?clientId=" + clientId),
    );
    assert.equal(
      list.items.filter((row: ProjectRecord) => row.id === project.id).length,
      count,
    );
  }
  assert.equal(
    (
      await post(admin, "transfer", { revision: previous, clientId: from.id })
    ).status(),
    409,
  );
  await change("archive");
  assert.equal(current.state, "archived");
  assert.equal((await post(admin, "archive")).status(), 409);
  assert.equal(
    (await post(admin, "transfer", { clientId: from.id })).status(),
    409,
  );
  assert.equal((await post(member, "reactivate")).status(), 403);
  assert.deepEqual(await read(), current);
  await change("delete");
  assert.equal(current.state, "trash");
  assert.equal(current.wasArchived, true);
  assert.equal((await mark(admin)).status(), 400);
  assert.equal((await post(admin, "reactivate")).status(), 409);
  await change("restore");
  assert.equal(current.state, "archived");
  assert.equal((await post(admin, "restore")).status(), 409);
  await change("reactivate");
  assert.equal(current.state, "active");
  assert.equal(current.wasArchived, false);
  await change("delete");
  await change("restore");
  assert.equal(current.state, "active");
  assert.equal(current.clientId, to.id);
  assert.equal((await json(await member.get(path))).participant, true);
}
