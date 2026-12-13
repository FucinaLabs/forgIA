import { requireAdmin } from "../../../lib/identity";
import { listRoles } from "../../../domains/access/roles";
export default defineEventHandler(async (event) =>
  listRoles((await requireAdmin(event)).id),
);
