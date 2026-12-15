import assert from "node:assert/strict";
import type pg from "pg";
import type { APIRequestContext, APIResponse } from "@playwright/test";

export async function verifyGitlab(
  db: pg.Pool,
  admin: APIRequestContext,
  member: APIRequestContext,
  anonymous: APIRequestContext,
  stale: APIRequestContext,
  memberId: string,
) {
  const json = async (response: APIResponse, status = 200) => {
    assert.equal(response.status(), status, await response.text());
    return response.json();
  };
  await db.query("DELETE FROM public.forgia_rate_limit");
  const systems = "/api/ticketing/systems";
  const addSystem = async (suffix = "") =>
    json(
      await admin.post(systems, {
        data: {
          name: `GitLab fixture ${suffix}`,
          provider: "gitlab",
          url: `https://git-fixture:9443/gitlab/${suffix}`,
        },
      }),
    );
  const saved = await addSystem();
  const systemUrl = `${systems}/${saved.id}`;
  const credential = { action: "credential", key: "fixture-gitlab-admin" };
  const client = await json(
    await admin.post("/api/clients", {
      data: { name: "GitLab fixture", description: "" },
    }),
    201,
  );
  const project = await json(
    await admin.post("/api/projects", {
      data: { clientId: client.id, name: "GitLab fixture", description: "" },
    }),
    201,
  );
  const base = `/api/projects/${project.id}/ticketing`;
  const connect = { systemId: saved.id, externalProject: "71" };
  for (const [actor, status] of [
    [anonymous, 401],
    [stale, 403],
    [member, 403],
  ] as const)
    assert.equal(
      (
        await actor.post(systems, {
          data: {
            name: "Denied",
            provider: "gitlab",
            url: "https://git-fixture:9443/gitlab/denied",
          },
        })
      ).status(),
      status,
    );
  assert.equal((await admin.post(base, { data: connect })).status(), 409);
  const bad = await admin.post(systemUrl, {
    data: { ...credential, key: "wrong-gitlab-token" },
  });
  assert.equal(bad.status(), 502);
  assert.ok(!(await bad.text()).includes("fixture-gitlab-secret"));
  await json(await admin.post(systemUrl, { data: credential }));
  const encrypted = (
    await db.query(
      "SELECT key_encrypted FROM forgia_ticketing_credential WHERE system_id=$1",
      [saved.id],
    )
  ).rows[0].key_encrypted as Buffer;
  assert.ok(!encrypted.includes(Buffer.from(credential.key)));
  const listing = await json(await admin.get(systems));
  assert.ok(!JSON.stringify(listing).includes(credential.key));
  assert.equal(
    listing.items.find((item: { id: string }) => item.id === saved.id).provider,
    "gitlab",
  );
  const projects = await json(
    await admin.post(systemUrl, {
      data: { action: "projects", q: "Fixture", page: 1 },
    }),
  );
  assert.deepEqual(projects.items, [
    { id: "71", name: "Fixture / GitLab", identifier: "fixture/gitlab" },
  ]);
  const association = await json(await admin.post(base, { data: connect }));
  const url = `${base}/${association.id}`;
  const search = {
    action: "search",
    q: "",
    page: 1,
    pageSize: 20,
    statusId: "",
  };
  const tickets = await json(await admin.post(url, { data: search }));
  assert.equal(tickets.total, 23);
  assert.equal(tickets.items.length, 20);
  assert.equal(tickets.items[0].id, "1"); // project-local IID, not the global issue ID
  assert.equal(
    tickets.items[0].url,
    "https://git-fixture:9443/gitlab/fixture/gitlab/-/issues/1",
  );
  assert.equal(tickets.projectName, "Fixture / GitLab");
  assert.equal(
    tickets.projectUrl,
    "https://git-fixture:9443/gitlab/fixture/gitlab",
  );
  assert.deepEqual(
    (await json(await admin.post(url, { data: { action: "statuses" } }))).items,
    [
      { id: "closed", name: "Closed" },
      { id: "opened", name: "Open" },
    ],
  );
  assert.equal(
    (
      await json(
        await admin.post(url, { data: { ...search, statusId: "closed" } }),
      )
    ).total,
    3,
  );
  assert.equal(
    (await json(await admin.post(url, { data: { ...search, q: "issue 23" } })))
      .total,
    1,
  );
  assert.equal(
    (await json(await admin.post(url, { data: { ...search, page: 2 } }))).items
      .length,
    3,
  );
  assert.equal(
    (await admin.post(url, { data: { ...search, statusId: "1" } })).status(),
    400,
  );
  assert.equal(tickets.items[0].description, "GitLab fixture description");
  const record = await json(await admin.get(`/api/projects/${project.id}`));
  await json(
    await admin.post(`/api/projects/${project.id}/people/add`, {
      data: { revision: record.revision, personId: memberId },
    }),
  );
  assert.equal((await member.post(url, { data: search })).status(), 409);
  await json(
    await member.post(systemUrl, {
      data: { action: "credential", key: "fixture-gitlab-member" },
    }),
  );
  assert.equal((await member.post(base, { data: connect })).status(), 403);
  assert.equal((await member.post(url, { data: search })).status(), 200);
  assert.equal(
    (await admin.post(systemUrl, { data: { action: "delete" } })).status(),
    409,
  );
  // Same provider operations with missing totals and hostile upstream responses.
  for (const suffix of [
    "no-total",
    "wrong-project",
    "wrong-user",
    "redirect",
  ]) {
    const system = await addSystem(suffix);
    const systemPath = `${systems}/${system.id}`;
    const response = await admin.post(systemPath, { data: credential });
    if (suffix === "redirect") {
      assert.equal(response.status(), 502);
      continue;
    }
    await json(response);
    const link = await json(
      await admin.post(base, {
        data: { systemId: system.id, externalProject: "71" },
      }),
    );
    const endpoint = `${base}/${link.id}`;
    const page = await admin.post(endpoint, { data: search });
    if (suffix === "no-total") {
      const result = await json(page);
      assert.equal(result.total, null);
      assert.equal(result.hasMore, true);
      const last = await json(
        await admin.post(endpoint, { data: { ...search, page: 2 } }),
      );
      assert.equal(last.hasMore, false);
      assert.equal(last.items.length, 3);
      const external = await json(
        await admin.post(systemPath, {
          data: { action: "projects", q: "", page: 1 },
        }),
      );
      assert.equal(external.total, null);
      assert.equal(external.hasMore, true);
    } else assert.equal(page.status(), 502);
    await json(await admin.post(endpoint, { data: { action: "disconnect" } }));
    await json(await admin.post(systemPath, { data: { action: "delete" } }));
  }
  // An identical URL in another company never reuses credentials or associations.
  const company = await json(
    await admin.post("/api/companies", {
      data: { name: "GitLab isolated fixture" },
    }),
    201,
  );
  const headers = { "x-forgia-company": company.id };
  assert.equal(
    (
      await admin.post(systemUrl, {
        headers,
        data: { action: "projects", q: "", page: 1 },
      })
    ).status(),
    404,
  );
  const isolated = await json(
    await admin.post(systems, {
      headers,
      data: {
        name: "GitLab isolated",
        provider: "gitlab",
        url: "https://git-fixture:9443/gitlab/",
      },
    }),
  );
  assert.equal(
    (
      await admin.post(`${systems}/${isolated.id}`, {
        headers,
        data: { action: "projects", q: "", page: 1 },
      })
    ).status(),
    409,
  );
  await json(
    await admin.post(systemUrl, { data: { action: "remove-credential" } }),
  );
  assert.equal((await admin.post(url, { data: search })).status(), 409);
  assert.equal((await member.post(url, { data: search })).status(), 200);
  await json(await admin.post(url, { data: { action: "disconnect" } }));
  await json(await admin.post(systemUrl, { data: { action: "delete" } }));
}
