import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type pg from "pg";
import {
  expect,
  type APIRequestContext,
  type APIResponse,
} from "@playwright/test";
import {
  integrationExec,
  identityReplica,
  integrationFault,
} from "../../support/integration-container";

async function until(check: () => Promise<boolean>, message: string) {
  for (let n = 0; n < 200; n++) {
    if (await check()) return;
    await delay(100);
  }
  assert.fail(message);
}

export async function verifyCloneQueue(
  db: pg.Pool,
  admin: APIRequestContext,
  projectId: string,
  connectionId: string,
  repositoryId: string,
) {
  const base = `/api/projects/${projectId}`;
  const api = base + "/implementations";
  const token = "fixture-git-token";
  const body = async (res: APIResponse) => {
    const text = await res.text();
    assert.doesNotMatch(
      text,
      /fixture-git-token|fixture-remote-secret|expired-secret/,
    );
    assert.equal(res.status(), 200, text);
    return JSON.parse(text);
  };
  const privateRepo = await body(
    await admin.post(base + "/repositories", {
      data: {
        name: "Z preparation",
        url: "https://git-fixture:9443/preparation.git",
        visibility: "private",
        username: "fixture",
        token,
        credentialMode: "temporary",
        referenceBranch: "main",
      },
    }),
  );
  const gitTokens = (value: string) => [
    { repositoryId: privateRepo.id, username: "fixture", token: value },
  ];
  const gate = (action: "hold" | "fail" | "open") => {
    integrationExec("git-fixture", [
      "sh",
      "-c",
      "rm -f /tmp/hold-preparation /tmp/fail-preparation /tmp/seen-preparation" +
        (action === "open" ? "" : " && touch /tmp/" + action + "-preparation"),
    ]);
  };
  const start = (requestId: string, privateTarget = false) =>
    admin
      .post(api, {
        data: {
          requestId,
          connectionId,
          ticketId: "1",
          repositoryIds: privateTarget
            ? [repositoryId, privateRepo.id]
            : [repositoryId],
          ...(privateTarget ? { gitTokens: gitTokens(token) } : {}),
        },
      })
      .then(body);
  const state = async (id: string) =>
    (
      await db.query(
        `SELECT i.state,i.revision,i.current_phase,i.last_error_code,i.prepared_repositories,
    (SELECT count(*)::int FROM forgia_preparation_cleanup p WHERE p.implementation_id=i.id) AS pending,
    (SELECT count(*)::int FROM forgia_implementation_repo r WHERE r.implementation_id=i.id AND r.base_commit IS NOT NULL) AS accepted,
    (SELECT count(*)::int FROM forgia_implementation_checkpoint c WHERE c.implementation_id=i.id AND phase='prepare' AND status='completed') AS receipts,
    (SELECT count(*)::int FROM public.forgia_implementation_job j WHERE j.implementation_id=i.id AND state IN ('queued','running')) AS active
    FROM forgia_implementation i WHERE i.id=$1`,
        [id],
      )
    ).rows[0];
  const command = async (
    id: string,
    action: "cancel" | "resume",
    credential?: string,
  ) =>
    body(
      await admin.post(api + "/" + id, {
        data: {
          revision: (await state(id)).revision,
          action,
          ...(credential ? { gitTokens: gitTokens(credential) } : {}),
        },
      }),
    );
  const waitStopped = async (id: string, code: string) => {
    await until(async () => {
      const r = await state(id);
      return !r.active && !r.pending;
    }, "job or provisional workspace still active");
    const row = await state(id);
    assert.equal(row.last_error_code, code, JSON.stringify(row));
    if (row.current_phase === "prepare") {
      assert.equal(row.accepted, 0);
      assert.equal(row.receipts, 0);
    }
    return row;
  };
  const held = async (id: string) => {
    await until(
      async () =>
        (await state(id)).prepared_repositories === 1 &&
        integrationExec("git-fixture", [
          "sh",
          "-c",
          "if test -f /tmp/seen-preparation; then echo ready; fi",
        ]).length > 0,
      "second clone did not start",
    );
    const detail = await body(await admin.get(api + "/" + id));
    assert.equal(detail.currentPhase, "prepare");
    assert.equal(detail.preparedRepositories, 1);
    assert.deepEqual(
      detail.repositories.map(
        (r: { baseCommit: string | null }) => r.baseCommit,
      ),
      [null, null],
    );
  };
  try {
    gate("hold");
    const key = randomUUID();
    const [a, b] = await Promise.all([start(key, true), start(key, true)]);
    assert.equal(a.id, b.id);
    assert.equal(a.currentPhase, "prepare");
    await held(a.id);
    const [cancel, revoked, normal] = await Promise.all([
      start(randomUUID()),
      start(randomUUID()),
      start(randomUUID()),
    ]);
    for (const entry of [cancel, revoked, normal]) {
      assert.equal(entry.state, "queued");
      assert.equal((await state(entry.id)).pending, 0);
    }
    await db.query(
      "UPDATE forgia_implementation SET execution_connections='{}' WHERE id=$1",
      [revoked.id],
    );
    await command(cancel.id, "cancel");
    await waitStopped(cancel.id, "cancelled");
    await command(a.id, "cancel");
    await waitStopped(a.id, "cancelled");
    await waitStopped(revoked.id, "access-revoked");
    assert.equal(
      (await waitStopped(normal.id, "provider-unavailable")).receipts,
      1,
    );
    gate("fail");
    await command(a.id, "resume", token);
    await waitStopped(a.id, "git-clone-failed");
    gate("open");
    await command(a.id, "resume", "expired-secret");
    await waitStopped(a.id, "git-auth");

    // A changed source during clone must invalidate the entire batch.
    gate("hold");
    await command(a.id, "resume", token);
    await held(a.id);
    await db.query(
      "UPDATE forgia_repository SET revision=revision+1 WHERE id=$1",
      [privateRepo.id],
    );
    gate("open");
    await waitStopped(a.id, "access-revoked");

    // Stop the actual web process with one checkout complete. Expire the
    // old lease on the fixture database to avoid a 90-second test sleep.
    gate("hold");
    await command(a.id, "resume", token);
    await held(a.id);
    integrationFault("restart");
    gate("open");
    await db.query(
      "UPDATE public.forgia_implementation_job SET lease_expires_at=now()-interval '1 second' WHERE implementation_id=$1 AND state='running'",
      [a.id],
    );
    await waitStopped(a.id, "git-token-required");

    // Two independent Nitro schedulers on a shared test volume. The second
    // must not take over until expiry, even after losing the first container.
    gate("hold");
    await command(a.id, "resume", token);
    await held(a.id);
    const attempt = async (job?: string) =>
      (
        await db.query(
          "SELECT id,worker_id,attempts,lease_token,state FROM public.forgia_implementation_job WHERE implementation_id=$1 AND (id=$2 OR ($2 IS NULL AND state='running'))",
          [a.id, job ?? null],
        )
      ).rows[0];
    const owner = await attempt();
    assert.ok(owner.worker_id && owner.lease_token);
    identityReplica("join");
    assert.deepEqual(await attempt(), owner);
    identityReplica("kill");
    try {
      gate("open");
      assert.deepEqual(await attempt(), owner);
      const lost = await db.query(
        "UPDATE public.forgia_implementation_job SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1 AND lease_token=$2 AND state='running'",
        [owner.id, owner.lease_token],
      );
      assert.equal(lost.rowCount, 1);
      const interrupted = await waitStopped(a.id, "git-token-required");
      assert.equal(interrupted.receipts, 0);
      assert.equal(interrupted.pending, 0);
      const successor = await attempt(owner.id);
      assert.ok(successor.worker_id);
      assert.notEqual(successor.worker_id, owner.worker_id);
      assert.equal(successor.attempts, owner.attempts + 1);
      assert.equal(successor.lease_token, null);
    } finally {
      identityReplica("recover");
    }
    await until(
      async () =>
        (await admin.get("/api/health").catch(() => null))?.status() === 200,
      "primary did not recover",
    );
    assert.equal(
      (await body(await admin.get(api + "/" + a.id))).lastErrorCode,
      "git-token-required",
    );

    gate("hold");
    await command(a.id, "resume", token);
    await held(a.id);
    await db.query(
      "UPDATE public.forgia_implementation_job SET deadline_at=clock_timestamp()-interval '1 second' WHERE implementation_id=$1 AND state='running'",
      [a.id],
    );
    gate("open");
    await waitStopped(a.id, "runtime-timeout");

    gate("hold");
    await command(a.id, "resume", token);
    await held(a.id);
    integrationFault("pause");
    try {
      gate("open");
      await delay(1200);
    } finally {
      integrationFault("unpause");
    }
    const accepted = await waitStopped(a.id, "provider-unavailable");
    assert.equal(accepted.accepted, 2);
    assert.equal(accepted.receipts, 1);
    const resources = async () =>
      (
        await db.query(
          "SELECT DISTINCT workspace_resource FROM forgia_implementation_repo WHERE implementation_id=$1",
          [a.id],
        )
      ).rows;
    const before = await resources();
    assert.equal(before.length, 1);
    assert.ok(before[0].workspace_resource);
    gate("fail");
    await command(a.id, "resume");
    assert.equal((await waitStopped(a.id, "provider-unavailable")).receipts, 1);
    assert.equal((await state(a.id)).prepared_repositories, 2);
    assert.deepEqual(await resources(), before);
    const org = "00000000-0000-4000-8000-000000000001";
    for (const root of ["files/impl-git", "impl-workspaces"]) {
      const ids = integrationExec("forgia", [
        "ls",
        "-1",
        `/var/lib/forgia/${root}/${org}/${projectId}/${a.id}/resources`,
      ]);
      assert.equal(ids.toString().trim(), before[0].workspace_resource);
    }
    // A real periodic sweep with both replicas alive. Keep the registered
    // checkout, recent work, and the same path under an unknown organization.
    const directory = "/var/lib/forgia/repos/" + org + "/" + projectId;
    const foreign = directory.replace(org, randomUUID());
    const live = directory + "/" + privateRepo.id;
    const recent = directory + "/" + randomUUID();
    const orphan = directory + "/" + randomUUID();
    const backup = directory + "/.backup-" + randomUUID();
    const stage = integrationExec("forgia", [
      "mktemp",
      "-d",
      directory + "/.staging-XXXXXX",
    ])
      .toString()
      .trim();
    integrationExec("forgia", [
      "mkdir",
      "-p",
      foreign + "/" + privateRepo.id,
      recent,
      orphan,
      backup,
    ]);
    integrationExec("forgia", [
      "touch",
      "-d",
      "3 days ago",
      stage,
      orphan,
      backup,
      live,
      foreign + "/" + privateRepo.id,
    ]);
    const listing = () =>
      integrationExec("forgia", ["ls", "-A1", directory])
        .toString()
        .trim()
        .split("\n")
        .sort();
    const beforeSweep = listing();
    const stale = [stage, backup, orphan].map((path) => path.split("/").at(-1));
    assert.ok(stale.every((id) => id && beforeSweep.includes(id)));
    await db.query(
      "UPDATE public.forgia_periodic SET next_run=now() WHERE task='cleanup'",
    );
    await expect
      .poll(listing, { timeout: 45000, intervals: [500, 1500, 3000] })
      .toEqual(beforeSweep.filter((item) => !stale.includes(item)));
    integrationExec("forgia", ["test", "-d", foreign + "/" + privateRepo.id]);
    integrationExec("forgia", ["test", "-d", live]);
    integrationExec("forgia", ["test", "-d", recent]);
  } finally {
    gate("open");
    const linked = await body(await admin.get(base + "/repositories"));
    const current = linked.items.find(
      (repo: { id: string }) => repo.id === privateRepo.id,
    );
    await body(
      await admin.delete(base + "/repositories/" + privateRepo.id, {
        data: { revision: current.revision },
      }),
    );
  }
}
