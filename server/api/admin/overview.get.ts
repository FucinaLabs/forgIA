import { getEffectiveSmtp } from "../../lib/smtp";
import { getDatabase, getRootDatabase } from "../../lib/database";
import { requireAdmin } from "../../lib/identity";

export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  const db = getDatabase();
  const [people, invitations, settings, audit] = await Promise.all([
    db.query(
      'SELECT id, name, email, "isAdmin", "isInstallationAdmin", "twoFactorEnabled", "createdAt" FROM "user" WHERE id NOT LIKE \'preview:%\' ORDER BY "createdAt", id',
    ),
    db.query(`SELECT id, email, expires_at AS "expiresAt", created_at AS "createdAt", delivery_status AS "deliveryStatus",
      CASE WHEN accepted_at IS NOT NULL THEN 'accepted' WHEN revoked_at IS NOT NULL THEN 'revoked'
      WHEN expires_at <= now() THEN 'expired' ELSE 'pending' END AS status FROM forgia_invitation ORDER BY created_at DESC LIMIT 100`),
    db.query(
      'SELECT name, description, invitation_ttl_hours AS "invitationTtlHours" FROM forgia_instance WHERE id = 1',
    ),
    db.query(`SELECT a.id::text, a.action, u.email AS actor,
      COALESCE(t.email, i.email, a.target_id) AS target, a.created_at AS "createdAt"
      FROM forgia_audit a LEFT JOIN "user" u ON u.id = a.actor_id
      LEFT JOIN "user" t ON t.id = a.target_id LEFT JOIN forgia_invitation i ON i.id::text = a.target_id
      ORDER BY a.id DESC LIMIT 50`),
  ]);
  const installationAudit = actor.isInstallationAdmin
    ? (
        await getRootDatabase().query(`
    SELECT 'installation:' || a.id::text AS id,a.action,u.email AS actor,coalesce(t.email,a.target_id) AS target,a.created_at AS "createdAt"
    FROM public.forgia_installation_audit a LEFT JOIN public."user" u ON u.id=a.actor_id
    LEFT JOIN public."user" t ON t.id=a.target_id ORDER BY a.id DESC LIMIT 50`)
      ).rows
    : [];
  const smtp = await getEffectiveSmtp();
  return {
    people: people.rows,
    invitations: invitations.rows,
    settings: {
      ...settings.rows[0],
      smtpConfigured: Boolean(smtp.host && smtp.from),
    },
    audit: [...audit.rows, ...installationAudit]
      .sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      )
      .slice(0, 50),
  };
});
