import { z } from "zod";
import { pageSizeSchema } from "../../../shared/schemas/pagination";
import { requireAdmin } from "../../lib/identity";
import { fail } from "../../lib/security";
import {
  isDiagnosticsEnabled,
  readDiagnostics,
} from "../../domains/audit/diagnostics";

const schema = z.strictObject({
  q: z.string().trim().max(160).default(""),
  kind: z
    .enum(["all", "expected", "handled", "unexpected", "logging-failed"])
    .default("all"),
  source: z.enum(["all", "server", "interview"]).default("all"),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: pageSizeSchema,
});

export default defineEventHandler(async (event) => {
  if (!isDiagnosticsEnabled()) fail(404, "Operazione non disponibile.");
  const actor = await requireAdmin(event);
  if (!actor.isInstallationAdmin && !event.context.organization?.id)
    fail(403, "Operazione non consentita.");
  const input = schema.safeParse(getQuery(event));
  if (!input.success) fail(400, "Filtri non validi.");
  setHeader(event, "Cache-Control", "no-store");
  return readDiagnostics(
    input.data.page,
    input.data.pageSize ?? 50,
    input.data.q,
    actor.isInstallationAdmin ? null : event.context.organization.id,
    { kind: input.data.kind, source: input.data.source },
  );
});
