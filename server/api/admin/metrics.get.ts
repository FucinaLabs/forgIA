import { z } from "zod";
import {
  metricsScopeSchema,
  metricsWindowSchema,
} from "../../../shared/schemas/metrics";
import { requireAdmin } from "../../lib/identity";
import { fail } from "../../lib/security";
import { readAdminMetrics } from "../../domains/audit/metrics";

const schema = z.strictObject({
  window: metricsWindowSchema.default("24h"),
  scope: metricsScopeSchema.default("company"),
});

export default defineEventHandler(async (event) => {
  const actor = await requireAdmin(event);
  const parsed = schema.safeParse(getQuery(event));
  if (!parsed.success) fail(400, "Filtri non validi.");
  const { window, scope } = parsed.data;
  const organizationId = event.context.organization?.id ?? null;
  if (scope === "installation" && !actor.isInstallationAdmin)
    fail(403, "Operazione riservata agli amministratori di ForgIA.");
  if (scope === "company" && !organizationId)
    fail(403, "Operazione non consentita.");
  setHeader(event, "Cache-Control", "no-store");
  return readAdminMetrics(
    window,
    scope,
    scope === "company" ? organizationId : null,
    actor.isInstallationAdmin === true,
  );
});
