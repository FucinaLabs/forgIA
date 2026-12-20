import assert from "node:assert/strict";
import type pg from "pg";
import type { APIRequestContext } from "@playwright/test";
export async function verifySmtp(
  db: pg.Pool,
  admin: APIRequestContext,
  member: APIRequestContext,
  anonymous: APIRequestContext,
  stale: APIRequestContext,
) {
  const path = "/api/admin/smtp";
  const initial = await (await admin.get(path)).json();
  const password = "smtp-fixture-secret-only";
  const input = {
    revision: initial.revision,
    enabled: true,
    host: "127.0.0.1",
    port: 1,
    secure: false,
    username: "fixture",
    sender: "forgia@example.test",
    password,
    clearPassword: false,
  };
  for (const [actor, status] of [
    [anonymous, 401],
    [stale, 403],
    [member, 403],
  ] as const) {
    assert.equal((await actor.get(path)).status(), status);
    assert.equal((await actor.put(path, { data: input })).status(), status);
  }
  assert.equal(
    (await admin.put(path, { data: { ...input, sender: "invalid" } })).status(),
    400,
  );
  assert.equal((await admin.put(path, { data: input })).status(), 200);
  assert.equal((await admin.put(path, { data: input })).status(), 409);
  const response = await admin.get(path),
    data = await response.json();
  assert.equal(data.hasPassword, true);
  assert.equal(data.host, input.host);
  assert.equal((await admin.get("/api/admin/overview")).status(), 200);
  assert.ok(!JSON.stringify(data).includes(password));
  assert.equal("password" in data, false);
  assert.equal("password_encrypted" in data, false);
  // A closed local port ensures no message can leave the test environment.
  const attempt = await admin.post("/api/invitations", {
    data: { email: "smtp-delivery@example.test", delivery: "email" },
  });
  assert.equal(attempt.status(), 201);
  assert.equal((await attempt.json()).emailStatus, "failed");
  const encrypted = (
    await db.query(
      "SELECT password_encrypted FROM organization_default.forgia_smtp_settings WHERE id=1",
    )
  ).rows[0].password_encrypted as Buffer;
  assert.ok(Buffer.isBuffer(encrypted));
  assert.ok(!encrypted.includes(Buffer.from(password)));
  // Dedicated settings are isolated, and creating a company applies the migration.
  const company = await (
    await admin.post("/api/companies", {
      data: { name: "SMTP isolated fixture" },
    })
  ).json();
  const other = await (
    await admin.get(path, { headers: { "x-forgia-company": company.id } })
  ).json();
  assert.equal(other.hasPassword, false);
  assert.equal(other.enabled, false);
  assert.equal(other.host, "");
  // Empty password preserves the secret. Disabling returns to the server fallback.
  assert.equal(
    (
      await admin.put(path, {
        data: {
          ...input,
          revision: data.revision,
          enabled: false,
          password: "",
        },
      })
    ).status(),
    200,
  );
  const disabled = await (await admin.get(path)).json();
  assert.equal(disabled.hasPassword, true);
  assert.equal((await admin.get("/api/admin/overview")).status(), 200);
  assert.equal(
    (
      await admin.put(path, {
        data: {
          ...input,
          revision: disabled.revision,
          enabled: false,
          password: "",
          clearPassword: true,
        },
      })
    ).status(),
    200,
  );
  assert.equal((await (await admin.get(path)).json()).hasPassword, false);
  const audits = await db.query(
    "SELECT * FROM organization_default.forgia_audit WHERE action='smtp.settings.updated'",
  );
  assert.ok(audits.rows.length >= 3);
  assert.ok(!JSON.stringify(audits.rows).includes(password));
}
