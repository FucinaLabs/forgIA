import { requireInstallationAdmin } from "../../lib/identity";
import { body } from "../../lib/security";
import { monitorSettingsPatchSchema } from "../../../shared/schemas/monitor-settings";
import { updateMonitorSettings } from "../../domains/audit/monitor-settings";

export default defineEventHandler(async (event) => {
  await requireInstallationAdmin(event);
  const input = await body(event, monitorSettingsPatchSchema);
  setHeader(event, "Cache-Control", "no-store");
  return updateMonitorSettings(input);
});
