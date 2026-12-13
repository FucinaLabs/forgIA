import { pageSizeSchema } from "../../../shared/schemas/pagination";
import { z } from "zod";
import { requireAdmin } from "../../lib/identity";
import { fail } from "../../lib/security";
import { readAuditLog } from "../../domains/audit/read";
const schema = z.strictObject({
  q: z.string().trim().max(160).optional(),
  actor: z.string().trim().max(160).optional(),
  target: z.string().trim().max(160).optional(),
  action: z.string().trim().max(160).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  scope: z.enum(["company", "installation"]).default("company"),
  pageSize: pageSizeSchema,
  page: z.coerce.number().int().min(1).max(100000).default(1),
});
export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  const input = schema.safeParse(getQuery(event));
  if (!input.success) fail(400, "Filtri non validi.");
  if (input.data.scope === "installation" && !actor.isInstallationAdmin)
    fail(403, "Operazione non consentita.");
  return readAuditLog(input.data.scope, input.data.page, input.data);
});
