import assert from "node:assert/strict";
import type { APIRequestContext } from "@playwright/test";
import { expectStatus, headers, post, read } from "../browser/resource-actions";

export async function verifyKnowledgeLimits(
  api: APIRequestContext,
  other: APIRequestContext,
  path: string,
) {
  const list = () => read(other, path);
  const large = "é".repeat(32768);
  const create = (title: string, content: string, status = 201) =>
    post(api, path, { title, content }, status);
  assert.equal((await list()).items.length, 0);
  await create("Too big", large + "a", 400);
  const one = await create("First", large);
  await create("Second", large);
  await create("Third", large);
  await create(" first ", "duplicate", 409);
  await expectStatus(
    await api.patch(path + "/" + one.id, {
      headers,
      data: { title: "Second" },
    }),
    409,
  );
  const pending = await Promise.all(
    [api, other].map((actor, i) =>
      actor.post(path, {
        headers,
        data: { title: "Last " + i, content: large },
      }),
    ),
  );
  assert.deepEqual(pending.map((r) => r.status()).sort(), [201, 409]);
  const full = await list();
  assert.equal(full.totalBytes, 262144);
  assert.equal(full.items.length, 4);
  assert.equal(
    full.items.find((x: { id: string }) => x.id === one.id).title,
    "First",
  );
  for (const item of full.items)
    await expectStatus(
      await api.delete(path + "/" + item.id, { headers }),
      200,
    );
  for (let i = 0; i < 20; i++) await create("Small " + i, "x");
  await create("One too many", "x", 409);
  const items = (await list()).items;
  assert.equal(items.length, 20);
  for (const item of items)
    await expectStatus(
      await api.delete(path + "/" + item.id, { headers }),
      200,
    );
  assert.equal((await list()).totalBytes, 0);
}

export async function verifyOrganizationBoundary(
  api: APIRequestContext,
  member: APIRequestContext,
  foreign: Record<string, string>,
  path: string,
  clientId: string,
  email: string,
) {
  const remote = { ...headers, ...foreign };
  const remoteCreate = async (url: string, data: unknown) =>
    expectStatus(await api.post(url, { headers: remote, data }), 201);
  const localDoc = { title: "Shared name", content: "Local rules" };
  const remoteDoc = { ...localDoc, content: "Foreign rules" };
  const org = "/api/admin/knowledge";
  const local = await post(api, org, localDoc, 201);
  const remoteOrg = await remoteCreate(org, remoteDoc);
  const customer = await remoteCreate("/api/clients", {
    name: "Orbit",
    description: "Hidden",
  });
  const foreignProject = await remoteCreate("/api/projects", {
    name: "Mercury",
    clientId: customer.id,
    description: "Hidden",
  });
  const there = "/api/projects/" + foreignProject.id + "/knowledge";
  const here = path + "/knowledge";
  const projectItem = await post(api, here, localDoc, 201);
  const remoteItem = await remoteCreate(there, remoteDoc);
  for (const [localPath, remotePath, id, otherId] of [
    [org, org, local.id, remoteOrg.id],
    [here, there, projectItem.id, remoteItem.id],
  ] as const) {
    const localUrl = localPath + "/" + id;
    await expectStatus(
      await api.patch(localUrl, { headers: remote, data: { enabled: false } }),
      404,
    );
    await expectStatus(await api.delete(localUrl, { headers: remote }), 404);
    const localList = await read(api, localPath);
    const remoteList = await expectStatus(
      await api.get(remotePath, { headers: foreign }),
      200,
    );
    assert.deepEqual(
      localList.items.map((d: { content: string }) => d.content),
      [localDoc.content],
    );
    assert.deepEqual(
      remoteList.items.map((d: { content: string }) => d.content),
      [remoteDoc.content],
    );
    await expectStatus(
      await api.delete(remotePath + "/" + otherId, { headers: remote }),
      200,
    );
    await expectStatus(await api.delete(localUrl, { headers }), 200);
  }
  for (const url of [
    path,
    "/api/clients/" + clientId,
    there.replace("/knowledge", ""),
    "/api/clients/" + customer.id,
  ]) {
    const local = url === path || url.endsWith(clientId);
    assert.equal(
      (await api.get(url, { headers: local ? foreign : {} })).status(),
      404,
    );
  }
  const people = "/api/clients/" + customer.id + "/people/";
  const lookup = await expectStatus(
    await api.post(people + "lookup", { headers: remote, data: { email } }),
    200,
  );
  assert.equal(lookup.person, null);
  assert.deepEqual(
    (
      await expectStatus(
        await api.post(people + "search", {
          headers: remote,
          data: { q: email },
        }),
        200,
      )
    ).items,
    [],
  );
  assert.equal(
    (await member.get("/api/knowledge", { headers: foreign })).status(),
    403,
  );
}

export async function verifyReadOnlyKnowledge(
  api: APIRequestContext,
  member: APIRequestContext,
  path: string,
  clientId: string,
) {
  const endpoint = path + "/knowledge";
  const draft = { title: "Private to project", content: "Retained rules" };
  const doc = await post(api, endpoint, draft, 201);
  for (const url of [endpoint, "/api/admin/knowledge"])
    await post(member, url, draft, 403);
  const sibling = await post(
    api,
    "/api/projects",
    { name: "Sibling", description: "", clientId },
    201,
  );
  const other = "/api/projects/" + sibling.id + "/knowledge";
  assert.deepEqual((await read(api, other)).items, []);
  await expectStatus(
    await api.patch(other + "/" + doc.id, {
      headers,
      data: { enabled: false },
    }),
    404,
  );
  await expectStatus(await api.delete(other + "/" + doc.id, { headers }), 404);
  await post(api, path + "/archive", {
    revision: (await read(api, path)).revision,
  });
  const target = endpoint + "/" + doc.id;
  await post(api, endpoint, { ...draft, title: "Blocked" }, 409);
  await expectStatus(
    await api.patch(target, { headers, data: { enabled: false } }),
    409,
  );
  await expectStatus(await api.delete(target, { headers }), 409);
  const result = await read(api, endpoint);
  assert.equal(result.canManage, false);
  assert.deepEqual(result.items, [doc]);
}
