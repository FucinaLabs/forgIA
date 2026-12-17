import { recordDiagnostic } from "../audit/diagnostics";
import { failureCategory } from "../audit/failure";
import { getEffectiveSmtp } from "../../lib/smtp";
import { getCookie } from "h3";
import {
  localeCookieName,
  normalizeLocale,
} from "../../../shared/i18n/messages";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { defineEventHandler, setResponseStatus } from "h3";
import { getConfig } from "../../lib/config";
import { getDatabase, transaction } from "../../lib/database";
import { sendInvitation } from "../../lib/email";
import { requireGlobalCapability } from "../access/authorization";
import { assertGlobalCapability } from "../access/service";
import { audit, body, digest, fail, limited } from "../../lib/security";

export default defineEventHandler(async (event) => {
  const actor = await requireGlobalCapability(event, "people.invite");
  const input = await body(
    event,
    z
      .object({
        email: z.email().trim().toLowerCase().max(254),
        delivery: z.enum(["link", "email"]),
      })
      .strict(),
  );
  await limited(`invite:${actor.id}`, 20);
  const config = getConfig();
  if (input.delivery === "email") {
    const smtp = await getEffectiveSmtp();
    if (!smtp.host || !smtp.from)
      fail(422, "Configura SMTP prima di inviare un invito per email.");
  }
  const token = randomBytes(32).toString("base64url");
  const id = randomUUID();
  const invitation = await transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(50481501)");
    await assertGlobalCapability(client, actor.id, "people.invite");
    if (
      (
        await client.query('SELECT id FROM "user" WHERE email = $1', [
          input.email,
        ])
      ).rowCount
    )
      fail(409, "Questa persona ha già un account su ForgIA.");
    await client.query(
      "UPDATE forgia_invitation SET revoked_at = now() WHERE email = $1 AND accepted_at IS NULL AND revoked_at IS NULL",
      [input.email],
    );
    const instance = (
      await client.query(
        "SELECT name, invitation_ttl_hours FROM forgia_instance WHERE id = 1",
      )
    ).rows[0]!;
    const expiresAt = new Date(
      Date.now() + instance.invitation_ttl_hours * 3600000,
    );
    await client.query(
      "INSERT INTO forgia_invitation (id, email, token_hash, invited_by, expires_at, delivery_status) VALUES ($1, $2, $3, $4, $5, $6)",
      [
        id,
        input.email,
        digest(token),
        actor.id,
        expiresAt,
        input.delivery === "email" ? "pending" : "link",
      ],
    );
    await audit(client, actor.id, "invitation.created", id);
    return { id, email: input.email, expiresAt, instanceName: instance.name };
  });
  // Fragments never reach access logs or Referer headers; only this response/email contains the raw token.
  const link = `${config.url}/invite#token=${token}&company=${event.context.organization.id}`;
  let emailStatus = "not-requested";
  if (input.delivery === "email") {
    const mailStarted = Date.now();
    try {
      await sendInvitation(
        input.email,
        link,
        invitation.instanceName,
        invitation.expiresAt,
        normalizeLocale(getCookie(event, localeCookieName)),
      );
      emailStatus = "sent";
    } catch (error) {
      const smtpErr = error as { command?: unknown; responseCode?: unknown };
      const reason = failureCategory(error);
      recordDiagnostic({
        source: "server",
        kind: "handled",
        referenceId: id,
        event: "invitation-email-failed",
        category: reason,
        summary: `Invio email di invito non riuscito: ${reason}`,
        operation: {
          area: "email",
          name: "invitation.email",
          step: "smtp.send",
          targetType: "invitation",
          targetId: id,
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
          fields: { delivery: input.delivery, invitationId: id },
          omitted: [
            { field: "email", reason: "pii-omitted" },
            { field: "link", reason: "contains-invitation-token" },
          ],
        },
        extraSecrets: [token, link, input.email],
        error,
        details: { reason },
      });
      emailStatus = "failed";
    }
    await getDatabase().query(
      "UPDATE forgia_invitation SET delivery_status = $1 WHERE id = $2",
      [emailStatus, id],
    );
    await audit(getDatabase(), actor.id, `invitation.email.${emailStatus}`, id);
  }
  setResponseStatus(event, 201);
  return {
    invitation: {
      id,
      email: invitation.email,
      expiresAt: invitation.expiresAt,
    },
    link,
    emailStatus,
  };
});
