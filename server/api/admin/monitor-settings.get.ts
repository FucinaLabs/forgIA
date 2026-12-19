import { requireAdmin } from "../../lib/identity";
import { getMonitorSettings } from "../../domains/audit/monitor-settings";

export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  setHeader(event, "Cache-Control", "no-store");
  return getMonitorSettings({ bypassCache: true });
});
