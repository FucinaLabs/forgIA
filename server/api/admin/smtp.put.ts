import { requireAdmin } from "../../lib/identity";
import { body, audit, fail, limited } from "../../lib/security";
import { transaction } from "../../lib/database";
import { encryptSmtp } from "../../lib/smtp";
import { smtpSchema } from "../../../shared/schemas/smtp";
export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  const input = await body(event, smtpSchema);
  await limited(`smtp:${event.context.organization?.id}:${actor.id}`, 20);
  await transaction(async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(50481501)");
    if (
      !(
        await db.query('SELECT 1 FROM "user" WHERE id=$1 AND "isAdmin"', [
          actor.id,
        ])
      ).rowCount
    )
      fail(403, "Permesso amministrativo revocato.");
    const current = (
      await db.query(
        "SELECT revision,current_setting('forgia.organization_id',true) AS scope FROM forgia_smtp_settings WHERE id=1 FOR UPDATE",
      )
    ).rows[0];
    if (current.revision !== input.revision)
      fail(409, "I dati sono stati modificati. Aggiorna la pagina e riprova.");
    const password = input.password
      ? encryptSmtp(input.password, current.scope || "")
      : null;
    await db.query(
      "UPDATE forgia_smtp_settings SET enabled=$1,host=$2,port=$3,secure=$4,username=$5,sender=$6,password_encrypted=CASE WHEN $7 THEN NULL WHEN $8::bytea IS NOT NULL THEN $8 ELSE password_encrypted END,revision=revision+1 WHERE id=1",
      [
        input.enabled,
        input.host,
        input.port,
        input.secure,
        input.username,
        input.sender,
        input.clearPassword,
        password,
      ],
    );
    await audit(db, actor.id, "smtp.settings.updated");
  });
  return { updated: true };
});
