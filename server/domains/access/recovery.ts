import { randomBytes, randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import type pg from "pg";
import type { AppLocale } from "../../../shared/i18n/messages";
import { getConfig } from "../../lib/config";
import { getRootDatabase, transaction } from "../../lib/database";
import { sendRecoveryEmail } from "../../lib/email";
import { auditInstallation, digest, fail } from "../../lib/security";
import { getEffectiveSmtp } from "../../lib/smtp";
import { recordDiagnostic } from "../audit/diagnostics";
import { failureCategory } from "../audit/failure";

export type AdminRecoveryMode = "reset-mfa" | "password-link" | "full-link";

async function clearUserSessionsAndMfa(
  db: pg.PoolClient,
  userId: string,
  clearMfa: boolean,
) {
  if (clearMfa) {
    await db.query(
      'UPDATE public."user" SET "twoFactorEnabled" = false, "updatedAt" = now() WHERE id = $1',
      [userId],
    );
    await db.query('DELETE FROM public."twoFactor" WHERE "userId" = $1', [
      userId,
    ]);
  }
  await db.query('DELETE FROM public.session WHERE "userId" = $1', [userId]);
}

async function resolveInstanceName(db: pg.PoolClient | pg.Pool) {
  const row = (
    await db.query<{ name: string }>(
      "SELECT display_name AS name FROM public.forgia_organization WHERE schema_name='organization_default'",
    )
  ).rows[0];
  return row?.name || "ForgIA";
}

export async function adminRecoverPerson(input: {
  actorId: string;
  companyId: string;
  personId: string;
  mode: AdminRecoveryMode;
  delivery: "link" | "email";
  locale: AppLocale;
  baseUrl: string;
}) {
  if (input.actorId === input.personId)
    fail(400, "Usa la sezione Sicurezza del tuo account.");

  if (input.mode !== "reset-mfa" && input.delivery === "email") {
    const smtp = await getEffectiveSmtp();
    if (!smtp.host || !smtp.from)
      fail(
        422,
        "Configura SMTP prima di inviare un link di recupero per email.",
      );
  }

  const rawToken =
    input.mode === "reset-mfa" ? "" : randomBytes(32).toString("base64url");
  const tokenId = randomUUID();

  const prepared = await transaction(async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(50481501)");
    const actor = (
      await db.query<{ global: boolean; member: boolean }>(
        `SELECT u."isAdmin" AS global, coalesce(m.is_admin, false) AS member
         FROM public."user" u
         LEFT JOIN public.forgia_organization_member m ON m.person_id = u.id AND m.organization_id = $2
         WHERE u.id = $1`,
        [input.actorId, input.companyId],
      )
    ).rows[0];
    if (!actor || (!actor.global && !actor.member))
      fail(403, "Permesso amministrativo revocato.");

    const target = (
      await db.query<{
        email: string;
        global: boolean;
        member: boolean;
      }>(
        `SELECT u.email, u."isAdmin" AS global, m.person_id IS NOT NULL AS member
         FROM public."user" u
         LEFT JOIN public.forgia_organization_member m ON m.person_id = u.id AND m.organization_id = $2
         WHERE u.id = $1 AND u.id NOT LIKE 'preview:%'
         FOR UPDATE OF u`,
        [input.personId, input.companyId],
      )
    ).rows[0];
    if (!target || (!target.member && !target.global))
      fail(404, "Persona non trovata.");
    if (target.global && !actor.global)
      fail(
        403,
        "Solo un amministratore di ForgIA può gestire il recupero di questo account.",
      );

    await db.query(
      "UPDATE public.forgia_recovery_token SET revoked_at = now() WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL",
      [input.personId],
    );

    if (input.mode === "reset-mfa") {
      await clearUserSessionsAndMfa(db, input.personId, true);
      await auditInstallation(
        db,
        input.actorId,
        "person.mfa.reset",
        input.personId,
      );
      return { kind: "reset-mfa" as const };
    }

    const resetMfa = input.mode === "full-link";
    const expiresAt = new Date(Date.now() + 24 * 3600 * 1000);
    await db.query(
      `INSERT INTO public.forgia_recovery_token
        (id, user_id, token_hash, reset_mfa, created_by, delivery_status, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        tokenId,
        input.personId,
        digest(rawToken),
        resetMfa,
        input.actorId,
        input.delivery === "email" ? "pending" : "link",
        expiresAt,
      ],
    );
    await auditInstallation(
      db,
      input.actorId,
      "person.recovery.created",
      input.personId,
    );
    const instanceName = await resolveInstanceName(db);
    return {
      kind: "link" as const,
      email: target.email,
      expiresAt,
      resetMfa,
      instanceName,
    };
  }, getRootDatabase());

  if (prepared.kind === "reset-mfa") {
    return { mode: input.mode };
  }

  const link = `${input.baseUrl}/recovery#token=${rawToken}`;
  let emailStatus: "not-requested" | "sent" | "failed" = "not-requested";
  if (input.delivery === "email") {
    const mailStarted = Date.now();
    try {
      await sendRecoveryEmail(
        prepared.email,
        link,
        prepared.instanceName,
        prepared.expiresAt,
        prepared.resetMfa,
        input.locale,
      );
      emailStatus = "sent";
    } catch (error) {
      const smtpErr = error as { command?: unknown; responseCode?: unknown };
      const reason = failureCategory(error);
      recordDiagnostic({
        source: "server",
        kind: "handled",
        referenceId: tokenId,
        event: "recovery-email-failed",
        category: reason,
        summary: `Invio email di recupero (admin) non riuscito: ${reason}`,
        operation: {
          area: "email",
          name: "recovery.email.admin",
          step: "smtp.send",
          targetType: "recovery_token",
          targetId: tokenId,
          durationMs: Date.now() - mailStarted,
        },
        external: {
          service: "smtp",
          ...(typeof smtpErr?.command === "string"
            ? { command: smtpErr.command.slice(0, 32) }
            : {}),
          ...(typeof smtpErr?.responseCode === "number"
            ? { responseCode: smtpErr.responseCode }
            : {}),
        },
        input: {
          fields: {
            mode: input.mode,
            delivery: input.delivery,
            personId: input.personId,
          },
          omitted: [
            { field: "email", reason: "pii-omitted" },
            { field: "link", reason: "contains-recovery-token" },
          ],
        },
        extraSecrets: [rawToken, link, prepared.email],
        error,
        organizationId: input.companyId,
      });
      emailStatus = "failed";
    }
    await getRootDatabase().query(
      "UPDATE public.forgia_recovery_token SET delivery_status = $1 WHERE id = $2",
      [emailStatus, tokenId],
    );
    await auditInstallation(
      getRootDatabase(),
      input.actorId,
      `person.recovery.email.${emailStatus}`,
      input.personId,
    );
  }

  return {
    mode: input.mode,
    link,
    expiresAt: prepared.expiresAt,
    emailStatus,
  };
}

export async function requestSelfServiceRecovery(input: {
  email: string;
  locale: AppLocale;
  baseUrl: string;
}) {
  const smtp = getConfig().smtp;
  if (!smtp.host || !smtp.from)
    fail(
      422,
      "Per recuperare la password è necessario configurare l’SMTP di sistema.",
    );

  const rawToken = randomBytes(32).toString("base64url");
  const tokenId = randomUUID();

  const prepared = await transaction(async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(50481501)");
    const user = (
      await db.query<{ id: string; email: string }>(
        "SELECT id, email FROM public.\"user\" WHERE email = $1 AND id NOT LIKE 'preview:%' FOR UPDATE",
        [input.email],
      )
    ).rows[0];
    if (!user) return null;

    await db.query(
      "UPDATE public.forgia_recovery_token SET revoked_at = now() WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL",
      [user.id],
    );
    const expiresAt = new Date(Date.now() + 3600 * 1000);
    await db.query(
      `INSERT INTO public.forgia_recovery_token
        (id, user_id, token_hash, reset_mfa, created_by, delivery_status, expires_at)
       VALUES ($1, $2, $3, false, NULL, 'pending', $4)`,
      [tokenId, user.id, digest(rawToken), expiresAt],
    );
    const instanceName = await resolveInstanceName(db);
    return { userId: user.id, email: user.email, expiresAt, instanceName };
  }, getRootDatabase());

  if (!prepared) return { ok: true };

  const link = `${input.baseUrl}/recovery#token=${rawToken}`;
  let emailStatus: "sent" | "failed" = "sent";
  const mailStarted = Date.now();
  try {
    await sendRecoveryEmail(
      prepared.email,
      link,
      prepared.instanceName,
      prepared.expiresAt,
      false,
      input.locale,
      smtp,
    );
  } catch (error) {
    const smtpErr = error as { command?: unknown; responseCode?: unknown };
    const reason = failureCategory(error);
    recordDiagnostic({
      source: "server",
      kind: "handled",
      referenceId: tokenId,
      event: "recovery-email-failed",
      category: reason,
      summary: `Invio email di recupero self-service non riuscito: ${reason}`,
      operation: {
        area: "email",
        name: "recovery.email.self",
        step: "smtp.send",
        targetType: "recovery_token",
        targetId: tokenId,
        durationMs: Date.now() - mailStarted,
      },
      external: {
        service: "smtp",
        ...(typeof smtpErr?.command === "string"
          ? { command: smtpErr.command.slice(0, 32) }
          : {}),
        ...(typeof smtpErr?.responseCode === "number"
          ? { responseCode: smtpErr.responseCode }
          : {}),
      },
      input: {
        fields: { resetMfa: false },
        omitted: [
          { field: "email", reason: "pii-omitted" },
          { field: "link", reason: "contains-recovery-token" },
        ],
      },
      extraSecrets: [rawToken, link, prepared.email],
      error,
      organizationId: null,
    });
    emailStatus = "failed";
  }

  await getRootDatabase().query(
    "UPDATE public.forgia_recovery_token SET delivery_status = $1 WHERE id = $2",
    [emailStatus, tokenId],
  );
  await auditInstallation(
    getRootDatabase(),
    null,
    `person.recovery.email.${emailStatus}`,
    prepared.userId,
  );
  return { ok: true };
}

export async function previewRecoveryToken(token: string) {
  const row = (
    await getRootDatabase().query<{
      resetMfa: boolean;
      expiresAt: Date;
    }>(
      `SELECT reset_mfa AS "resetMfa", expires_at AS "expiresAt"
       FROM public.forgia_recovery_token
       WHERE token_hash = $1 AND expires_at > clock_timestamp() AND used_at IS NULL AND revoked_at IS NULL`,
      [digest(token)],
    )
  ).rows[0];
  if (!row) fail(404, "Link di recupero non valido, scaduto o già utilizzato.");
  return {
    resetMfa: row.resetMfa,
    expiresAt: row.expiresAt.toISOString(),
  };
}

export async function completeRecovery(token: string, newPassword: string) {
  const passwordHash = await hashPassword(newPassword);
  return transaction(async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(50481501)");
    const row = (
      await db.query<{ id: string; user_id: string; reset_mfa: boolean }>(
        `SELECT id, user_id, reset_mfa
         FROM public.forgia_recovery_token
         WHERE token_hash = $1 AND expires_at > clock_timestamp() AND used_at IS NULL AND revoked_at IS NULL
         FOR UPDATE`,
        [digest(token)],
      )
    ).rows[0];
    if (!row)
      fail(400, "Link di recupero non valido, scaduto o già utilizzato.");

    const updated = await db.query(
      `UPDATE public.account
       SET password = $1, "updatedAt" = now()
       WHERE "userId" = $2 AND "providerId" = 'credential'`,
      [passwordHash, row.user_id],
    );
    if (!updated.rowCount) {
      await db.query(
        `INSERT INTO public.account (id, "accountId", "providerId", "userId", password)
         VALUES ($1, $2, 'credential', $2, $3)`,
        [randomUUID(), row.user_id, passwordHash],
      );
    }

    await clearUserSessionsAndMfa(db, row.user_id, row.reset_mfa);
    await db.query(
      "UPDATE public.forgia_recovery_token SET used_at = now() WHERE id = $1",
      [row.id],
    );
    await auditInstallation(
      db,
      row.user_id,
      "auth.recovery.password_reset",
      row.id,
    );
    return { resetMfa: row.reset_mfa };
  }, getRootDatabase());
}
