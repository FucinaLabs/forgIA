import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import type pg from "pg";
import type { APIRequestContext, APIResponse } from "@playwright/test";
import { githubBase } from "../../../server/domains/ticketing/providers/github";

export async function verifyGithub(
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
  assert.equal(githubBase("https://api.github.com"), "https://github.com/");
  assert.equal(githubBase("https://github.com/"), "https://github.com/");
  assert.equal(
    githubBase("https://enterprise.example.test"),
    "https://enterprise.example.test/",
  );
  for (const url of [
    "http://github.com",
    "https://user:secret@github.com",
    "https://github.com/owner/repo",
    "https://api.github.com/repos",
    "https://github.com/?token=secret",
  ])
    assert.throws(() => githubBase(url));
  const systems = "/api/ticketing/systems";
  const input = {
    name: "GitHub fixture",
    provider: "github",
    url: "https://git-fixture:9443/github",
  };
  const addSystem = async (suffix = "") =>
    json(
      await admin.post(systems, {
        data: {
          ...input,
          name: `GitHub fixture ${suffix}`,
          url: `${input.url}/${suffix}`,
        },
      }),
    );
  for (const [actor, status] of [
    [anonymous, 401],
    [stale, 403],
    [member, 403],
  ] as const)
    assert.equal((await actor.post(systems, { data: input })).status(), status);
  const system = await addSystem();
  const systemUrl = `${systems}/${system.id}`;
  const client = await json(
    await admin.post("/api/clients", {
      data: { name: "GitHub fixture", description: "" },
    }),
    201,
  );
  const project = await json(
    await admin.post("/api/projects", {
      data: { clientId: client.id, name: "GitHub fixture", description: "" },
    }),
    201,
  );
  const base = `/api/projects/${project.id}/ticketing`;
  const connect = {
    systemId: system.id,
    externalProject: "fixture/github-repo",
  };
  assert.equal((await admin.post(base, { data: connect })).status(), 409);
  const invalid = await admin.post(systemUrl, {
    data: { action: "credential", key: "bad-github-token" },
  });
  assert.equal(invalid.status(), 502);
  assert.ok(!(await invalid.text()).includes("fixture-github-secret"));
  const credential = { action: "credential", key: "fixture-github-admin" };
  await json(await admin.post(systemUrl, { data: credential }));
  const key = (
    await db.query(
      "SELECT key_encrypted FROM forgia_ticketing_credential WHERE system_id=$1",
      [system.id],
    )
  ).rows[0].key_encrypted as Buffer;
  assert.ok(!key.includes(Buffer.from(credential.key)));
  assert.ok(
    !JSON.stringify(await json(await admin.get(systems))).includes(
      credential.key,
    ),
  );
  const repos = await json(
    await admin.post(systemUrl, {
      data: { action: "projects", q: "github-repo", page: 1 },
    }),
  );
  assert.deepEqual(repos.items, [
    {
      id: "fixture/github-repo",
      name: "fixture/github-repo",
      identifier: "fixture/github-repo",
    },
  ]);
  const first = await json(
    await admin.post(systemUrl, {
      data: { action: "projects", q: "", page: 1 },
    }),
  );
  assert.equal(first.total, null);
  assert.equal(first.hasMore, true);
  const last = await json(
    await admin.post(systemUrl, {
      data: { action: "projects", q: "", page: 2 },
    }),
  );
  assert.equal(last.items.length, 2);
  assert.equal(last.hasMore, false);
  assert.equal(
    (
      await admin.post(base, {
        data: { ...connect, externalProject: "fixture/.." },
      })
    ).status(),
    400,
  );
  // Reads must not consume the lower creation threshold when several systems are shown.
  const actor = (await json(await admin.get("/api/identity"))).user.id;
  for (const prefix of ["ticketing:", "ticketing-systems:"]) {
    const digest = createHash("sha256")
      .update(prefix + actor)
      .digest("hex");
    await db.query(
      "INSERT INTO public.forgia_rate_limit(key,count,resets_at) VALUES($1,31,now()+interval '60 seconds') ON CONFLICT(key) DO UPDATE SET count=31,resets_at=EXCLUDED.resets_at",
      [digest],
    );
  }
  const association = await json(
    await admin.post(base, {
      data: { ...connect, externalProject: "FIXTURE/github-repo" },
    }),
  );
  assert.equal((await admin.post(base, { data: connect })).status(), 409);
  assert.equal(
    (await json(await admin.get(base))).items[0].externalProject,
    "fixture/github-repo",
  );
  const url = `${base}/${association.id}`;
  const search = {
    action: "search",
    q: "",
    statusId: "",
    page: 1,
    pageSize: 20,
  };
  const result = await json(await admin.post(url, { data: search }));
  assert.equal(result.total, 23);
  assert.equal(result.items.length, 20);
  assert.equal(result.items[0].id, "1");
  assert.equal(
    result.items[0].url,
    "https://git-fixture:9443/github/fixture/github-repo/issues/1",
  );
  assert.equal(result.items[0].description, "GitHub fixture description");
  assert.equal(result.projectName, "fixture/github-repo");
  assert.equal(
    result.projectUrl,
    "https://git-fixture:9443/github/fixture/github-repo",
  );
  assert.equal(
    (await json(await admin.post(url, { data: { ...search, page: 2 } }))).items
      .length,
    3,
  );
  assert.equal(
    (await json(await admin.post(url, { data: { ...search, q: "issue 23" } })))
      .total,
    1,
  );
  assert.equal(
    (
      await json(
        await admin.post(url, { data: { ...search, statusId: "closed" } }),
      )
    ).total,
    3,
  );
  assert.deepEqual(
    (await json(await admin.post(url, { data: { action: "statuses" } }))).items,
    [
      { id: "closed", name: "Closed" },
      { id: "open", name: "Open" },
    ],
  );
  assert.equal(
    (
      await admin.post(url, { data: { ...search, statusId: "opened" } })
    ).status(),
    400,
  );
  // Quoted user text must not turn into an assignee/repository/OR qualifier.
  assert.equal(
    (
      await json(
        await admin.post(url, {
          data: { ...search, q: '" OR repo:other/pwn assignee:someone "' },
        }),
      )
    ).total,
    0,
  );
  const record = await json(await admin.get(`/api/projects/${project.id}`));
  await json(
    await admin.post(`/api/projects/${project.id}/people/add`, {
      data: { revision: record.revision, personId: memberId },
    }),
  );
  assert.equal((await member.post(url, { data: search })).status(), 409);
  await json(
    await member.post(systemUrl, {
      data: { action: "credential", key: "fixture-github-member" },
    }),
  );
  assert.equal((await member.post(base, { data: connect })).status(), 403);
  assert.equal((await member.post(url, { data: search })).status(), 200);
  assert.equal(
    (await admin.post(systemUrl, { data: { action: "delete" } })).status(),
    409,
  );
  for (const suffix of [
    "wrong-project",
    "wrong-user",
    "pr-response",
    "incomplete",
    "too-many",
    "redirect",
    "rate-limit",
    "disabled",
  ]) {
    const extra = await addSystem(suffix),
      path = `${systems}/${extra.id}`;
    const keyResponse = await admin.post(path, { data: credential });
    if (["redirect", "rate-limit"].includes(suffix)) {
      assert.equal(keyResponse.status(), 502);
      continue;
    }
    await json(keyResponse);
    const connection = await admin.post(base, {
      data: { ...connect, systemId: extra.id },
    });
    if (suffix === "disabled") {
      assert.equal(connection.status(), 502);
      continue;
    }
    const linked = await json(connection),
      endpoint = `${base}/${linked.id}`;
    assert.equal(
      (await admin.post(endpoint, { data: search })).status(),
      suffix === "too-many" ? 400 : 502,
    );
    await json(await admin.post(endpoint, { data: { action: "disconnect" } }));
    await json(await admin.post(path, { data: { action: "delete" } }));
  }
  const company = await json(
    await admin.post("/api/companies", {
      data: { name: "GitHub isolated fixture" },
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
    await admin.post(systems, { headers, data: input }),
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
