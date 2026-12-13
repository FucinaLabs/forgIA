import { requireAdmin } from "../../../lib/identity";
import { accessOverview } from "../../../domains/access/service";

export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  return accessOverview();
});
