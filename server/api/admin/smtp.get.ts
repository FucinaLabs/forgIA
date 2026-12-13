import { requireAdmin } from "../../lib/identity";
import { getDatabase } from "../../lib/database";
import { getConfig } from "../../lib/config";
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const row = (
    await getDatabase().query(
      'SELECT enabled,host,port,secure,username,sender,revision,password_encrypted IS NOT NULL AS "hasPassword" FROM forgia_smtp_settings WHERE id=1',
    )
  ).rows[0];
  const config = getConfig().smtp;
  return { ...row, serverConfigured: !!(config.host && config.from) };
});
