import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { integrationExec } from "../../support/integration-container";
import {
  gitFailureReason,
  gitFailureMessages,
} from "../../../server/domains/repositories/diagnostics";
import type pg from "pg";
import type { APIRequestContext, APIResponse } from "@playwright/test";
import type {
  RepositoryInput,
  RepositoryRecord,
} from "../../../shared/schemas/repositories";
export async function verifyRepositories(
  db: pg.Pool,
  admin: APIRequestContext,
  member: APIRequestContext,
  anonymous: APIRequestContext,
  stale: APIRequestContext,
  memberId: string,
) {
  for (const [diagnostic, expected] of [
    [
      "fatal: Authentication failed for https://secret@example.test",
      "authentication",
    ],
    ["fatal: unable to access: Could not resolve host: example.test", "dns"],
    ["SSL certificate problem: secret", "tls"],
    ["The requested URL returned error: 403", "access"],
    ["fatal: repository secret not found", "access"],
    ["Failed to connect to example.test", "connection"],
    ["unexpected remote text with secret", "unknown"],
  ] as const) {
    assert.equal(gitFailureReason(diagnostic), expected);
    assert.ok(!gitFailureMessages[expected].includes("secret"));
  }
  async function json(response: APIResponse, status = 200) {
    assert.equal(response.status(), status, await response.text());
    return response.json();
  }
  const client = await json(
    await admin.post("/api/clients", {
      data: { name: "Git fixtures", description: "" },
    }),
    201,
  );
  const project = await json(
    await admin.post("/api/projects", {
      data: { clientId: client.id, name: "Git fixtures", description: "" },
    }),
    201,
  );
  const id = project.id,
    base = `/api/projects/${id}/repositories`;
  for (const [actor, status] of [
    [anonymous, 401],
    [stale, 403],
    [member, 403],
  ] as const) {
    assert.equal(
      (await actor.get("/api/admin/ai-exclusions")).status(),
      status,
    );
    assert.equal(
      (
        await actor.put("/api/admin/ai-exclusions", {
          data: { revision: 0, rules: [] },
        })
      ).status(),
      status,
    );
  }
  const input: RepositoryInput = {
    name: "Public fixture",
    url: "https://git-fixture:9443/public.git",
    visibility: "public",
    username: "oauth2",
    token: "",
    credentialMode: "temporary",
    referenceBranch: "",
  };
  const interview = `/api/projects/${id}/interviews/preview`;
  const interviewInput = {
    topic: "Fixture interview",
    mode: "new",
    history: [],
    provider: "openai",
    model: "fixture-not-a-model",
    apiKey: "fixture-only-key",
  };
  for (const [actor, status] of [
    [anonymous, 401],
    [stale, 403],
    [member, 403],
  ] as const)
    assert.equal(
      (await actor.post(interview, { data: interviewInput })).status(),
      status,
    );
  assert.equal(
    (await admin.post(interview, { data: interviewInput })).status(),
    422,
  );
  const list = async () =>
    (await json(await admin.get(base))).items as RepositoryRecord[];
  for (const [actor, status] of [
    [anonymous, 401],
    [stale, 403],
    [member, 404],
  ] as const) {
    assert.equal((await actor.get(base)).status(), status);
    assert.equal((await actor.post(base, { data: input })).status(), status);
  }
  const detail = await json(await admin.get(`/api/projects/${id}`));
  await json(
    await admin.post(`/api/projects/${id}/people/add`, {
      data: { revision: detail.revision, personId: memberId },
    }),
  );
  assert.equal((await member.get(base)).status(), 200);
  assert.equal((await member.post(base, { data: input })).status(), 403);
  async function delegation(enabled: boolean) {
    const project = await json(await admin.get(`/api/projects/${id}`));
    await json(
      await admin.post(`/api/projects/${id}/admin`, {
        data: {
          revision: project.accessRevision,
          personId: memberId,
          isProjectAdmin: enabled,
        },
      }),
    );
  }
  await delegation(true);
  assert.equal(
    (await member.post(base + "/probe", { data: input })).status(),
    200,
  );
  const pending = member.post(base + "/probe", {
    data: { ...input, url: "https://git-fixture:9443/slow.git" },
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  await delegation(false);
  assert.equal(
    (await pending).status(),
    403,
    "Revocation is checked again after the remote operation",
  );
  for (const url of [
    "http://git-fixture/public.git",
    "file:///tmp/repo",
    "ssh://git-fixture/repo.git",
    "-invalid",
    "https://git-fixture/repo.git?token=secret",
  ])
    assert.equal(
      (await admin.post(base, { data: { ...input, url } })).status(),
      400,
    );
  const probe = await json(await admin.post(base + "/probe", { data: input }));
  assert.deepEqual(probe.branches, ["develop", "main"]);
  assert.equal(probe.defaultBranch, "main");
  const defaultCompanyId = "00000000-0000-4000-8000-000000000001";
  const checkoutDir = (repoId: string) =>
    join("/var/lib/forgia/repos", defaultCompanyId, id, repoId);
  const copy = async (repoId: string) => {
    return integrationExec("forgia", [
      "node",
      "-e",
      `const fs = require("node:fs");
       const dir = process.argv[1];
       require("node:assert/strict").equal(fs.existsSync(dir + "/.git"), false);
       process.stdout.write(fs.readFileSync(dir + "/README.md"));`,
      checkoutDir(repoId),
    ]);
  };
  const failedInput = {
    ...input,
    url: "https://git-fixture:9443/clone-fails.git",
  };
  assert.equal(
    (await admin.post(base + "/probe", { data: failedInput })).status(),
    200,
  );
  const failedConnection = await admin.post(base, { data: failedInput });
  assert.equal(failedConnection.status(), 422);
  assert.ok(!(await failedConnection.text()).includes("fixture-remote-secret"));
  assert.deepEqual(await list(), [], "A failed clone cannot publish a link");
  const rejectedIdentity = await db.query(
    "SELECT count(*)::int AS count FROM public.forgia_repository_key",
  );
  assert.equal(rejectedIdentity.rows[0].count, 0);
  await delegation(true);
  const revokedConnection = member.post(base, {
    data: { ...input, url: "https://git-fixture:9443/slow.git" },
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  await delegation(false);
  assert.equal((await revokedConnection).status(), 403);
  assert.deepEqual(await list(), [], "Revocation prevents publishing the copy");
  const publicRepo = await json(await admin.post(base, { data: input }));
  const exclusionsUrl = `${base}/${publicRepo.id}/ai-exclusions`;
  for (const [actor, status] of [
    [anonymous, 401],
    [stale, 403],
  ] as const) {
    assert.equal((await actor.get(exclusionsUrl)).status(), status);
    assert.equal(
      (
        await actor.put(exclusionsUrl, { data: { revision: 0, rules: [] } })
      ).status(),
      status,
    );
  }
  assert.equal((await member.get(exclusionsUrl)).status(), 200);
  assert.equal(
    (
      await member.put(exclusionsUrl, {
        data: { revision: 0, rules: ["private/"] },
      })
    ).status(),
    403,
  );
  const exclusions = await json(await admin.get(exclusionsUrl));
  assert.ok(
    exclusions.inherited
      .find((group: { source: string }) => group.source === "built-in")
      .rules.includes(".env*"),
  );
  assert.deepEqual(
    exclusions.inherited.find(
      (group: { source: string }) => group.source === "repository-file",
    ).rules,
    ["fixture-sensitive/"],
  );
  const savedRules = await json(
    await admin.put(exclusionsUrl, {
      data: { revision: exclusions.revision, rules: ["private/"] },
    }),
  );
  assert.deepEqual(savedRules.rules, ["private/"]);
  assert.equal(
    (
      await admin.put(exclusionsUrl, {
        data: { revision: exclusions.revision, rules: [] },
      })
    ).status(),
    409,
  );
  assert.equal(
    (
      await admin.put(exclusionsUrl, {
        data: { revision: savedRules.revision, rules: ["!private/"] },
      })
    ).status(),
    400,
  );
  const resetRules = await json(
    await admin.put(exclusionsUrl, {
      data: { revision: savedRules.revision, rules: [] },
    }),
  );
  await delegation(true);
  const delegatedRules = await json(
    await member.put(exclusionsUrl, {
      data: { revision: resetRules.revision, rules: ["delegated-private/"] },
    }),
  );
  await delegation(false);
  assert.equal(
    (
      await member.put(exclusionsUrl, {
        data: { revision: delegatedRules.revision, rules: [] },
      })
    ).status(),
    403,
    "Revoking project administration revokes policy writes",
  );
  await json(
    await admin.put(exclusionsUrl, {
      data: { revision: delegatedRules.revision, rules: [] },
    }),
  );
  const connected = (await list())[0]!;
  assert.equal(connected.referenceBranch, "main");
  assert.match(connected.headOid!, /^[a-f0-9]{40,64}$/);
  assert.ok(connected.syncedAt);
  const policyFile = join(checkoutDir(publicRepo.id), ".forgiaignore");
  const originalPolicyFile = integrationExec("forgia", ["cat", policyFile]);
  const writePolicy = (content: string | Buffer) =>
    integrationExec(
      "forgia",
      [
        "node",
        "-e",
        "const fs = require('node:fs'); fs.writeFileSync(process.argv[1], fs.readFileSync(0))",
        policyFile,
      ],
      content,
    );
  try {
    writePolicy("!fixture-sensitive/\n");
    assert.equal(
      (await admin.post(interview, { data: interviewInput })).status(),
      422,
      "An invalid repository policy fails closed",
    );
  } finally {
    writePolicy(originalPolicyFile);
  }
  const preview = await json(
    await admin.post(interview, { data: interviewInput }),
  );
  assert.equal(preview.reply.kind, "question");
  assert.deepEqual(preview.consulted, [
    { repositoryId: publicRepo.id, commit: connected.headOid },
  ]);
  assert.ok(!JSON.stringify(preview).includes(interviewInput.apiKey));
  const previewError = await admin.post(interview, {
    data: { ...interviewInput, topic: "__runtime_error__" },
  });
  assert.equal(previewError.status(), 502);
  assert.ok(!(await previewError.text()).includes("fixture-key-must-not-leak"));
  const pendingPreview = admin.post(interview, {
    data: { ...interviewInput, topic: "__runtime_slow__" },
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  const changing = await json(await admin.get(`/api/projects/${id}`));
  await json(
    await admin.patch(`/api/projects/${id}`, {
      data: {
        revision: changing.revision,
        name: "Git fixtures revised",
        description: "",
      },
    }),
  );
  assert.equal(
    (await pendingPreview).status(),
    409,
    "A changed project invalidates the remote result",
  );
  const firstCopy = (await copy(publicRepo.id))!;
  assert.ok(firstCopy.includes(Buffer.from("Fixture only")));
  assert.equal(
    (
      await admin.post(base, { data: { ...input, url: input.url + "/" } })
    ).status(),
    409,
  );
  async function sync(
    repoId: string,
    supplied = "",
    actor = admin,
    status = 200,
  ) {
    const current = (await list()).find((r) => r.id === repoId)!;
    return json(
      await actor.post(`${base}/${repoId}/sync`, {
        data: { revision: current.revision, token: supplied },
      }),
      status,
    );
  }
  await sync(publicRepo.id, "", member, 403);
  const firstSync = await sync(publicRepo.id);
  assert.equal(firstSync.updated, false);
  assert.match(firstSync.headOid, /^[a-f0-9]{40,64}$/);
  assert.equal(firstSync.headOid, connected.headOid);
  assert.deepEqual(await copy(publicRepo.id), firstCopy);
  assert.equal((await sync(publicRepo.id)).updated, false);
  integrationExec("git-fixture", [
    "git",
    "--git-dir=/tmp/git-fixtures/public.git",
    "fetch",
    "/tmp/git-work",
    "main:main",
  ]);
  const nextSync = await sync(publicRepo.id);
  assert.equal(nextSync.updated, true);
  assert.notEqual(nextSync.headOid, firstSync.headOid);
  assert.ok(
    (await copy(publicRepo.id))!.includes(
      Buffer.from("Updated fixture content"),
    ),
  );
  assert.ok(
    !(await copy(publicRepo.id))!.includes(Buffer.from("git-fixture:9443")),
  );
  let publicRow = (await list()).find((r) => r.id === publicRepo.id)!;
  await json(
    await admin.put(`${base}/${publicRepo.id}`, {
      data: {
        ...input,
        referenceBranch: "develop",
        revision: publicRow.revision,
      },
    }),
  );
  assert.ok((await copy(publicRepo.id))!.includes(Buffer.from("Fixture only")));
  assert.ok(
    !(await copy(publicRepo.id))!.includes(
      Buffer.from("Updated fixture content"),
    ),
  );
  publicRow = (await list()).find((r) => r.id === publicRepo.id)!;
  await json(
    await admin.put(`${base}/${publicRepo.id}`, {
      data: { ...input, referenceBranch: "main", revision: publicRow.revision },
    }),
  );
  assert.ok(
    (await copy(publicRepo.id))!.includes(
      Buffer.from("Updated fixture content"),
    ),
  );
  const token = "fixture-git-token";
  const privateInput: RepositoryInput = {
    ...input,
    name: "Private fixture",
    url: "https://git-fixture:9443/private.git",
    visibility: "private",
    token,
  };
  const privateRepo = await json(
    await admin.post(base, { data: privateInput }),
  );
  let row = (await list()).find((r) => r.id === privateRepo.id)!;
  assert.equal(row.hasCredential, false);
  await sync(row.id, "", admin, 422);
  assert.ok(row.syncedAt);
  assert.ok(await copy(row.id));
  assert.equal((await sync(row.id, token)).updated, false);
  const successfulCopy = (await copy(row.id))!;
  await sync(row.id, "invalid-fixture-token", admin, 422);
  assert.deepEqual(await copy(row.id), successfulCopy);
  row = (await list()).find((r) => r.id === privateRepo.id)!;
  let stored = (
    await db.query(
      "SELECT url_encrypted,token_encrypted FROM organization_default.forgia_repository WHERE id=$1",
      [row.id],
    )
  ).rows[0];
  assert.equal(stored.token_encrypted, null);
  assert.ok(!stored.url_encrypted.includes(Buffer.from("private.git")));
  assert.equal(
    (
      await admin.post(`${base}/${row.id}/probe`, {
        data: { ...privateInput, token: "", revision: row.revision },
      })
    ).status(),
    422,
  );
  const bad = await admin.post(`${base}/${row.id}/probe`, {
    data: {
      ...privateInput,
      token: "invalid-fixture-token",
      revision: row.revision,
    },
  });
  assert.equal(bad.status(), 422);
  const badText = await bad.text();
  assert.ok(!badText.includes("invalid-fixture-token"));
  assert.ok(badText.includes("Il server Git ha rifiutato l’autenticazione"));
  await json(
    await admin.put(`${base}/${row.id}`, {
      data: {
        ...privateInput,
        credentialMode: "saved",
        revision: row.revision,
      },
    }),
  );
  row = (await list()).find((r) => r.id === privateRepo.id)!;
  assert.equal(row.hasCredential, true);
  assert.equal((await sync(row.id)).updated, false);
  row = (await list()).find((r) => r.id === privateRepo.id)!;
  stored = (
    await db.query(
      "SELECT token_encrypted FROM organization_default.forgia_repository WHERE id=$1",
      [row.id],
    )
  ).rows[0];
  assert.ok(!stored.token_encrypted.includes(Buffer.from(token)));
  await json(
    await admin.post(`${base}/${row.id}/probe`, {
      data: {
        ...privateInput,
        credentialMode: "saved",
        token: "",
        revision: row.revision,
      },
    }),
  );
  await json(
    await admin.put(`${base}/${row.id}`, {
      data: {
        ...privateInput,
        url: `https://oauth2:${token}@git-fixture:9443/private.git`,
        token: "",
        credentialMode: "saved",
        revision: row.revision,
      },
    }),
  );
  row = (await list()).find((r) => r.id === privateRepo.id)!;
  assert.equal(row.url, privateInput.url);
  assert.ok(!JSON.stringify(row).includes(token));
  const failed = await admin.put(`${base}/${row.id}`, {
    data: {
      ...privateInput,
      url: "https://git-fixture:9443/missing.git",
      credentialMode: "saved",
      revision: row.revision,
    },
  });
  assert.equal(failed.status(), 422);
  assert.equal(
    (await list()).find((r) => r.id === row.id)!.url,
    privateInput.url,
  );
  const previous = (await list()).find((r) => r.id === row.id)!;
  const previousCopy = (await copy(row.id))!;
  assert.equal(
    (
      await admin.put(`${base}/${row.id}`, {
        data: { ...failedInput, revision: row.revision },
      })
    ).status(),
    422,
  );
  assert.deepEqual(
    (await list()).find((r) => r.id === row.id),
    previous,
  );
  assert.deepEqual(await copy(row.id), previousCopy);
  await db.query(
    "INSERT INTO organization_default.forgia_repository_activity VALUES($1,'00000000-0000-4000-8000-000000000999',now()+interval '1 minute')",
    [row.id],
  );
  assert.equal(
    (
      await admin.delete(`${base}/${row.id}`, {
        data: { revision: row.revision },
      })
    ).status(),
    409,
  );
  assert.equal(
    (
      await admin.put(`${base}/${row.id}`, {
        data: { ...privateInput, revision: row.revision },
      })
    ).status(),
    409,
  );
  await sync(row.id, "", admin, 409);
  // The next HTTP update can reclaim an expired lease. Lose ownership again
  // while cloning. No candidate bytes should reach the shared checkout.
  await db.query(
    "UPDATE organization_default.forgia_repository_activity SET expires_at=now()-interval '1 second' WHERE repository_id=$1",
    [row.id],
  );
  const gate = await db.connect();
  const file = join(checkoutDir(row.id), "lease-marker");
  const marker = () =>
    integrationExec("forgia", [
      "sh",
      "-c",
      'if test -f "$1"; then echo current; fi',
      "sh",
      file,
    ])
      .toString()
      .trim();
  const open = () =>
    integrationExec("git-fixture", [
      "rm",
      "-f",
      "/tmp/hold-lease",
      "/tmp/seen-lease",
    ]);
  integrationExec("forgia", ["touch", file]);
  integrationExec("git-fixture", ["touch", "/tmp/hold-lease"]);
  const updating = admin.put(base + "/" + row.id, {
    data: {
      ...privateInput,
      url: "https://git-fixture:9443/preparation.git",
      referenceBranch: "main",
      revision: row.revision,
    },
  });
  let visible: string | undefined;
  let successor: string | undefined;
  try {
    await expect
      .poll(() =>
        integrationExec("git-fixture", [
          "sh",
          "-c",
          "if test -f /tmp/seen-lease; then echo ready; fi",
        ])
          .toString()
          .trim(),
      )
      .toBe("ready");
    await gate.query("BEGIN");
    await gate.query(
      "LOCK organization_default.forgia_repository_activity IN ACCESS EXCLUSIVE MODE",
    );
    successor = (
      await gate.query(
        "UPDATE organization_default.forgia_repository_activity SET lease_id=gen_random_uuid(),expires_at=now()+interval '1 minute' WHERE repository_id=$1 AND expires_at>now() RETURNING lease_id",
        [row.id],
      )
    ).rows[0].lease_id;
    open();
    await expect
      .poll(
        async () =>
          (
            await db.query(
              "SELECT 1 FROM pg_stat_activity WHERE application_name=$1 AND query LIKE 'SELECT 1 FROM forgia_repository_activity WHERE repository_id=%' AND wait_event_type='Lock'",
              ["forgia:" + defaultCompanyId],
            )
          ).rowCount,
      )
      .toBe(1);
    visible = marker();
  } finally {
    await gate.query("COMMIT").finally(() => gate.release());
    open();
  }
  assert.equal((await updating).status(), 409);
  assert.equal(marker(), "current");
  assert.equal(
    visible,
    "current",
    "a stale clone replaced the checkout before the lease check",
  );
  assert.deepEqual(await copy(row.id), previousCopy);
  assert.deepEqual(
    (await list()).find((r) => r.id === row.id),
    previous,
  );
  assert.equal(
    (
      await db.query(
        "SELECT lease_id FROM organization_default.forgia_repository_activity WHERE repository_id=$1",
        [row.id],
      )
    ).rows[0].lease_id,
    successor,
  );
  await db.query(
    "DELETE FROM organization_default.forgia_repository_activity WHERE repository_id=$1",
    [row.id],
  );
  const migrate = () =>
    admin.put(base + "/" + row.id, {
      data: {
        ...privateInput,
        url: "https://git-fixture:9443/migrated.git",
        credentialMode: "saved",
        referenceBranch: "develop",
        revision: row.revision,
      },
    });
  await db.query(`CREATE FUNCTION organization_default.abort_checkout() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'fixture checkout rollback'; END $$;
    CREATE CONSTRAINT TRIGGER abort_checkout AFTER UPDATE ON organization_default.forgia_repository
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION organization_default.abort_checkout()`);
  try {
    assert.equal((await migrate()).status(), 500);
    assert.deepEqual(
      (await list()).find((r) => r.id === row.id),
      previous,
    );
    assert.equal(marker(), "current");
    assert.deepEqual(await copy(row.id), previousCopy);
    const entries = integrationExec("forgia", [
      "ls",
      "-A1",
      checkoutDir("."),
    ]).toString();
    assert.doesNotMatch(entries, /^\.(?:staging|backup)-/m);
  } finally {
    await db.query(
      "DROP TRIGGER abort_checkout ON organization_default.forgia_repository; DROP FUNCTION organization_default.abort_checkout()",
    );
  }
  await json(await migrate());
  assert.equal(marker(), "");
  row = (await list()).find((r) => r.id === privateRepo.id)!;
  assert.ok(row.syncedAt);
  assert.match(row.headOid!, /^[a-f0-9]{40,64}$/);
  assert.ok((await copy(row.id))!.includes(Buffer.from("Fixture only")));
  assert.equal(row.referenceBranch, "develop");
  assert.equal(row.id, privateRepo.id);
  await json(
    await admin.delete(`${base}/${row.id}/credential`, {
      data: { revision: row.revision },
    }),
  );
  assert.equal(
    (await list()).find((r) => r.id === row.id)!.hasCredential,
    false,
  );
  await json(
    await admin.post(base, {
      data: {
        ...input,
        name: "Empty fixture",
        url: "https://git-fixture:9443/empty.git",
      },
    }),
    422,
  );
  assert.ok(!(await list()).some((r) => r.name === "Empty fixture"));
  const company = await json(
    await admin.post("/api/companies", {
      data: { name: "Git isolated company" },
    }),
    201,
  );
  const headers = { "x-forgia-company": company.id };
  assert.equal(
    (
      await admin.post(`${base}/${publicRepo.id}/sync`, {
        headers,
        data: { revision: 0 },
      })
    ).status(),
    404,
  );
  assert.equal((await admin.get(base, { headers })).status(), 404);
  const otherClient = await json(
    await admin.post("/api/clients", {
      headers,
      data: { name: "Git isolated client", description: "" },
    }),
    201,
  );
  const otherProject = await json(
    await admin.post("/api/projects", {
      headers,
      data: {
        clientId: otherClient.id,
        name: "Git isolated project",
        description: "",
      },
    }),
    201,
  );
  assert.equal(
    (
      await admin.post(`/api/projects/${otherProject.id}/repositories`, {
        headers,
        data: input,
      })
    ).status(),
    409,
    "Uniqueness is enforced across companies",
  );
  const ssr = await admin.get(`/projects/${id}`);
  assert.ok(!(await ssr.text()).includes(token));
  const events = (
    await db.query(
      "SELECT details FROM organization_default.forgia_audit WHERE action LIKE 'project.repository.%'",
    )
  ).rows;
  assert.ok(events.length >= 5);
  assert.ok(!JSON.stringify(events).includes(token));
  assert.ok(!JSON.stringify(events).includes("git-fixture"));
  // Purging a project removes only its internal registrations; the remote remains usable.
  const current = await json(await admin.get(`/api/projects/${id}`));
  await json(
    await admin.post(`/api/projects/${id}/delete`, {
      data: { revision: current.revision },
    }),
  );
  const trash = await json(await admin.get(`/api/projects/${id}`));
  await json(
    await admin.post(`/api/projects/${id}/purge`, {
      data: { revision: trash.revision },
    }),
  );
  assert.equal(
    (
      await db.query("SELECT 1 FROM public.forgia_repository_key WHERE id=$1", [
        publicRepo.id,
      ])
    ).rowCount,
    0,
  );
  integrationExec("forgia", ["test", "!", "-e", checkoutDir(publicRepo.id)]);
  const again = await admin.post(
    `/api/projects/${otherProject.id}/repositories`,
    { headers, data: input },
  );
  assert.equal(
    again.status(),
    200,
    "Remote was not deleted and global registration was released",
  );
  const otherCurrent = await json(
    await admin.get(`/api/projects/${otherProject.id}`, { headers }),
  );
  await json(
    await admin.post(`/api/projects/${otherProject.id}/delete`, {
      headers,
      data: { revision: otherCurrent.revision },
    }),
  );
  const otherTrash = await json(
    await admin.get(`/api/projects/${otherProject.id}`, { headers }),
  );
  await json(
    await admin.post(`/api/projects/${otherProject.id}/purge`, {
      headers,
      data: { revision: otherTrash.revision },
    }),
  );
}
