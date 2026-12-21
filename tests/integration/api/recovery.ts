import { flushBrowserCoverage } from "../../support/browser-coverage";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import type pg from "pg";
import type { BrowserDiagnostics } from "../../support/browser-diagnostics";

export async function verifyRecoveryApi(
  db: pg.Pool,
  admin: APIRequestContext,
  member: APIRequestContext,
  anonymous: APIRequestContext,
  adminId: string,
  memberId: string,
  companyId: string,
) {
  await db.query("DELETE FROM public.forgia_rate_limit");

  assert.equal(
    (
      await anonymous.post(`/api/admin/people/${memberId}/recovery`, {
        data: { mode: "reset-mfa", delivery: "link" },
      })
    ).status(),
    401,
  );
  assert.equal(
    (
      await member.post(`/api/admin/people/${memberId}/recovery`, {
        data: { mode: "reset-mfa", delivery: "link" },
      })
    ).status(),
    403,
  );
  assert.equal(
    (
      await admin.post(`/api/admin/people/${adminId}/recovery`, {
        data: { mode: "reset-mfa", delivery: "link" },
      })
    ).status(),
    400,
  );

  // Self-service request requires system SMTP (never org SMTP) and never leaks whether an email exists.
  const unknownReq = await anonymous.post("/api/recovery/request", {
    data: { email: "nobody@example.test" },
  });
  assert.equal(unknownReq.status(), 422);
  const unknownBody = (await unknownReq.json()) as {
    message?: string;
    statusMessage?: string;
  };
  assert.match(
    unknownBody.message || unknownBody.statusMessage || "",
    /SMTP di sistema/,
  );

  // Impersonation must block recovery mutations.
  const impersonateStart = await admin.post("/api/impersonation/start", {
    data: { targetId: memberId },
  });
  assert.equal(impersonateStart.status(), 200);
  assert.equal(
    (
      await admin.post(`/api/admin/people/${memberId}/recovery`, {
        data: { mode: "reset-mfa", delivery: "link" },
      })
    ).status(),
    403,
  );
  assert.equal(
    (await admin.post("/api/impersonation/stop", { data: {} })).status(),
    200,
  );

  // Dedicated fixture user to verify password-link, full-link, and reset-mfa end-to-end.
  const targetId = randomUUID();
  const targetEmail = `recovery-${targetId}@example.test`;
  await db.query(
    'INSERT INTO public."user" (id, name, email, "twoFactorEnabled", "emailVerified") VALUES ($1, $2, $3, true, true)',
    [targetId, "Recovery Fixture", targetEmail],
  );
  await db.query(
    'INSERT INTO public.account (id, "accountId", "providerId", "userId", password) VALUES ($1, $2, \'credential\', $2, \'old-hash\')',
    [randomUUID(), targetId],
  );
  await db.query(
    'INSERT INTO public."twoFactor" (id, secret, "backupCodes", "userId", verified) VALUES ($1, \'sec\', \'codes\', $2, true)',
    [randomUUID(), targetId],
  );
  await db.query(
    "INSERT INTO public.forgia_organization_member (organization_id, person_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
    [companyId, targetId],
  );
  await db.query(
    'INSERT INTO public.session (id, "expiresAt", token, "userId", "mfaVerified") VALUES ($1, now() + interval \'1 hour\', $2, $3, true)',
    [randomUUID(), `sess-${targetId}`, targetId],
  );

  try {
    // 1. password-link: stores only hash, single-use, invalidates sessions, preserves MFA.
    const linkRes = await admin.post(`/api/admin/people/${targetId}/recovery`, {
      data: { mode: "password-link", delivery: "link" },
    });
    assert.equal(linkRes.status(), 200, await linkRes.text());
    const linkJson = (await linkRes.json()) as { mode: string; link: string };
    assert.equal(linkJson.mode, "password-link");
    const token = new URL(linkJson.link).hash.replace(/^#token=/, "");
    assert.ok(token.length >= 40);

    const stored = (
      await db.query<{ token_hash: string }>(
        "SELECT token_hash FROM public.forgia_recovery_token WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1",
        [targetId],
      )
    ).rows[0];
    assert.ok(stored && stored.token_hash !== token);

    const previewRes = await anonymous.post("/api/recovery/preview", {
      data: { token },
    });
    assert.equal(previewRes.status(), 200);
    assert.equal((await previewRes.json()).resetMfa, false);

    const completeRes = await anonymous.post("/api/recovery/complete", {
      data: { token, password: "Recovered password! 9912" },
    });
    assert.equal(completeRes.status(), 200);
    assert.deepEqual(await completeRes.json(), { resetMfa: false });

    // Replay must fail.
    assert.equal(
      (
        await anonymous.post("/api/recovery/complete", {
          data: { token, password: "Recovered password! 9912" },
        })
      ).status(),
      400,
    );
    // Sessions revoked, MFA preserved.
    assert.equal(
      (
        await db.query('SELECT 1 FROM public.session WHERE "userId" = $1', [
          targetId,
        ])
      ).rowCount,
      0,
    );
    assert.equal(
      (
        await db.query<{ twoFactorEnabled: boolean }>(
          'SELECT "twoFactorEnabled" FROM public."user" WHERE id = $1',
          [targetId],
        )
      ).rows[0]?.twoFactorEnabled,
      true,
    );

    // 2. full-link: resets password AND disables MFA.
    const fullRes = await admin.post(`/api/admin/people/${targetId}/recovery`, {
      data: { mode: "full-link", delivery: "link" },
    });
    assert.equal(fullRes.status(), 200);
    const fullToken = new URL((await fullRes.json()).link).hash.replace(
      /^#token=/,
      "",
    );
    const fullPreview = await anonymous.post("/api/recovery/preview", {
      data: { token: fullToken },
    });
    assert.equal(fullPreview.status(), 200);
    assert.equal((await fullPreview.json()).resetMfa, true);

    const fullComplete = await anonymous.post("/api/recovery/complete", {
      data: { token: fullToken, password: "Full recovered! 8812" },
    });
    assert.equal(fullComplete.status(), 200);
    assert.deepEqual(await fullComplete.json(), { resetMfa: true });
    assert.equal(
      (
        await db.query<{ twoFactorEnabled: boolean }>(
          'SELECT "twoFactorEnabled" FROM public."user" WHERE id = $1',
          [targetId],
        )
      ).rows[0]?.twoFactorEnabled,
      false,
    );
    assert.equal(
      (
        await db.query('SELECT 1 FROM public."twoFactor" WHERE "userId" = $1', [
          targetId,
        ])
      ).rowCount,
      0,
    );

    // 3. reset-mfa: direct admin MFA reset revokes sessions & clears twoFactor.
    await db.query(
      'UPDATE public."user" SET "twoFactorEnabled" = true WHERE id = $1',
      [targetId],
    );
    await db.query(
      'INSERT INTO public."twoFactor" (id, secret, "backupCodes", "userId", verified) VALUES ($1, \'sec2\', \'codes2\', $2, true)',
      [randomUUID(), targetId],
    );
    await db.query(
      'INSERT INTO public.session (id, "expiresAt", token, "userId", "mfaVerified") VALUES ($1, now() + interval \'1 hour\', $2, $3, true)',
      [randomUUID(), `sess2-${targetId}`, targetId],
    );
    const resetRes = await admin.post(
      `/api/admin/people/${targetId}/recovery`,
      {
        data: { mode: "reset-mfa", delivery: "link" },
      },
    );
    assert.equal(resetRes.status(), 200);
    assert.equal(
      (
        await db.query<{ twoFactorEnabled: boolean }>(
          'SELECT "twoFactorEnabled" FROM public."user" WHERE id = $1',
          [targetId],
        )
      ).rows[0]?.twoFactorEnabled,
      false,
    );
    assert.equal(
      (
        await db.query('SELECT 1 FROM public.session WHERE "userId" = $1', [
          targetId,
        ])
      ).rowCount,
      0,
    );
  } finally {
    await db.query('DELETE FROM public."user" WHERE id = $1', [targetId]);
  }
}

export async function verifyRecoveryBrowser(
  admin: Page,
  base: string,
  diagnostics: BrowserDiagnostics,
  password: string,
  totp: (uri: string) => string,
  memberAuthenticator: string,
) {
  await admin.goto(base + "/users");
  const memberRow = admin
    .getByRole("table", { name: "Utenti", exact: true })
    .getByRole("row")
    .filter({ hasText: "luca@example.test" });
  await memberRow
    .getByRole("button", { name: "Recupero accesso", exact: true })
    .click();

  const dialog = admin.getByRole("dialog", {
    name: /Recupero accesso/,
  });
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole("button", { name: "Operazione di recupero", exact: true })
    .click();
  await admin
    .getByRole("option", {
      name: "Link per reimpostare la password",
      exact: true,
    })
    .click();
  await dialog
    .getByRole("button", { name: "Esegui recupero", exact: true })
    .click();

  const linkInput = dialog.getByLabel("Link personale di recupero", {
    exact: true,
  });
  await linkInput.waitFor();
  const recoveryLink = await linkInput.inputValue();
  assert.ok(recoveryLink.includes("/recovery#token="));

  await dialog
    .getByRole("button", { name: "Chiudi", exact: true })
    .last()
    .click();
  await dialog.waitFor({ state: "hidden" });

  // Open self-service /recovery in an anonymous context from /login.
  const anonContext = await admin
    .context()
    .browser()!
    .newContext({ viewport: { width: 1280, height: 900 } });
  await diagnostics.attach(anonContext);
  try {
    const page = await anonContext.newPage();
    await page.goto(base + "/login");
    await page
      .getByRole("link", { name: "Password dimenticata?", exact: true })
      .click();
    await expect(page).toHaveURL(base + "/recovery");
    await page.getByLabel("Email", { exact: true }).fill("nobody@example.test");
    await page
      .getByRole("button", { name: "Invia link di recupero", exact: true })
      .click();
    await page
      .getByText(
        "Per recuperare la password è necessario configurare l’SMTP di sistema.",
        { exact: true },
      )
      .waitFor();

    // Complete admin-issued password recovery link.
    await page.goto(recoveryLink);
    await expect(page).toHaveURL(base + "/recovery");
    const recoveredPassword = "Browser recovered! 7731";
    await page
      .getByLabel("Nuova password", { exact: true })
      .fill(recoveredPassword);
    await page
      .getByLabel("Conferma password", { exact: true })
      .fill(recoveredPassword);
    await page
      .getByRole("button", { name: "Aggiorna password", exact: true })
      .click();
    await page
      .getByRole("heading", { name: "Password aggiornata", exact: true })
      .waitFor();
    await page
      .getByRole("link", { name: "Vai all’accesso", exact: true })
      .click();
    await expect(page).toHaveURL(base + "/login");

    // Sign in with recovered password + existing TOTP.
    await page.getByLabel("Email", { exact: true }).fill("luca@example.test");
    await page.getByLabel("Password", { exact: true }).fill(recoveredPassword);
    await page.getByRole("button", { name: "Continua", exact: true }).click();
    await page
      .getByLabel("Codice a 6 cifre", { exact: true })
      .fill(totp(memberAuthenticator));
    await page
      .getByRole("button", { name: "Verifica e accedi", exact: true })
      .click();
    await page
      .getByRole("heading", { name: "Dashboard", exact: true })
      .waitFor();
  } finally {
    await flushBrowserCoverage(anonContext);
    await anonContext.close();
  }

  // Restore Luca's original password via admin API so subsequent identity.test.ts assertions work unchanged.
  const restore = await admin
    .context()
    .request.post(
      `${base}/api/admin/people/${
        (
          await (
            await admin.context().request.get(`${base}/api/admin/overview`)
          ).json()
        ).people.find((p: { email: string }) => p.email === "luca@example.test")
          .id
      }/recovery`,
      {
        headers: { Origin: base },
        data: { mode: "password-link", delivery: "link" },
      },
    );
  assert.equal(restore.status(), 200);
  const restoreToken = new URL((await restore.json()).link).hash.replace(
    /^#token=/,
    "",
  );
  assert.equal(
    (
      await admin.context().request.post(`${base}/api/recovery/complete`, {
        headers: { Origin: base },
        data: { token: restoreToken, password },
      })
    ).status(),
    200,
  );
}
