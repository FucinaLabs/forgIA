import assert from "node:assert/strict";
import type { APIRequestContext, APIResponse } from "@playwright/test";

export async function verifyOrganizationKnowledge(input: {
  admin: APIRequestContext;
  member: APIRequestContext;
  anonymous: APIRequestContext;
  stale: APIRequestContext;
}) {
  const { admin, member, anonymous, stale } = input;
  const json = async (response: APIResponse, status = 200) => {
    assert.equal(response.status(), status, await response.text());
    return response.json();
  };

  for (const [actor, status] of [
    [anonymous, 401],
    [stale, 403],
    [member, 200],
    [admin, 200],
  ] as const)
    await json(await actor.get("/api/knowledge"), status);
  assert.equal((await admin.get("/api/admin/knowledge")).status(), 200);
  assert.equal((await member.get("/api/admin/knowledge")).status(), 403);

  const created = await json(
    await admin.post("/api/admin/knowledge", {
      data: {
        title: "Organization operating rules",
        category: "conventions",
        content: "The organization requires small, reviewable changes.",
        enabled: true,
      },
    }),
    201,
  );
  assert.equal(created.title, "Organization operating rules");
  assert.equal(created.byteLength, created.content.length);

  const memberList = await json(await member.get("/api/knowledge"));
  assert.equal(memberList.canManage, false);
  assert.equal(memberList.enabledCount, 1);
  assert.equal(memberList.items[0].content, created.content);
  assert.equal(memberList.items[0].createdBy, "");
  assert.equal(memberList.items[0].updatedBy, "");
  const adminList = await json(await admin.get("/api/admin/knowledge"));
  assert.equal(adminList.canManage, true);
  assert.equal(adminList.items[0].id, created.id);
  assert.ok(adminList.items[0].createdBy);

  assert.equal(
    (
      await member.post("/api/admin/knowledge", {
        data: {
          title: "Unauthorized",
          content: "Must not be written by a member.",
        },
      })
    ).status(),
    403,
  );
  assert.equal(
    (
      await admin.post("/api/admin/knowledge", {
        data: {
          title: "Organization operating rules",
          content: "Duplicate titles are rejected.",
        },
      })
    ).status(),
    409,
  );

  const disabled = await json(
    await admin.patch(`/api/admin/knowledge/${created.id}`, {
      data: { enabled: false },
    }),
  );
  assert.equal(disabled.enabled, false);
  const afterDisableMemberList = await json(await member.get("/api/knowledge"));
  assert.equal(afterDisableMemberList.enabledCount, 0);
  assert.deepEqual(afterDisableMemberList.items, []);
  assert.equal(
    (
      await admin.delete(`/api/admin/knowledge/${created.id}`, {
        headers: { origin: "https://evil.example" },
      })
    ).status(),
    403,
  );

  const isolated = await json(
    await admin.post("/api/companies", {
      data: { name: "Organization knowledge isolation fixture" },
    }),
    201,
  );
  const isolatedHeaders = { "x-forgia-company": isolated.id };
  assert.deepEqual(
    (
      await json(
        await admin.get("/api/knowledge", { headers: isolatedHeaders }),
      )
    ).items,
    [],
  );
  const isolatedDocument = await json(
    await admin.post("/api/admin/knowledge", {
      headers: isolatedHeaders,
      data: {
        title: "Isolated organization rules",
        content: "This document belongs to a different organization.",
      },
    }),
    201,
  );
  assert.equal(
    (await json(await admin.get("/api/knowledge"))).items.some(
      (item: { id: string }) => item.id === isolatedDocument.id,
    ),
    false,
  );
  assert.equal(
    (
      await json(
        await admin.get("/api/knowledge", { headers: isolatedHeaders }),
      )
    ).items[0].id,
    isolatedDocument.id,
  );

  await json(
    await admin.delete(`/api/admin/knowledge/${isolatedDocument.id}`, {
      headers: isolatedHeaders,
    }),
  );
  await json(await admin.delete(`/api/admin/knowledge/${created.id}`));
  assert.deepEqual((await json(await admin.get("/api/knowledge"))).items, []);
}
