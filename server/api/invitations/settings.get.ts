import { getEffectiveSmtp } from "../../lib/smtp";
import { requireGlobalCapability } from "../../domains/access/authorization";
import { getDatabase } from "../../lib/database";

export default defineEventHandler(async (event) => {
  await requireGlobalCapability(event, "people.invite");
  const settings = (
    await getDatabase().query(
      'SELECT name, description, invitation_ttl_hours AS "invitationTtlHours" FROM forgia_instance WHERE id = 1',
    )
  ).rows[0];
  const smtp = await getEffectiveSmtp();
  return { ...settings, smtpConfigured: Boolean(smtp.host && smtp.from) };
});
