import {
  closeDatabases,
  reportDatabaseUsage,
  evictIdleOrganizationPools,
  getRootDatabase,
} from "../lib/database";
import { configureOrganizationMigrations } from "../domains/organizations/schema";
import { reencryptRotatedRecords } from "../domains/organizations/reencrypt";
import {
  cleanupAuditLogs,
  getMonitorSettings,
} from "../domains/audit/monitor-settings";

import { cleanupExpiredInterviews } from "../domains/interviews/attachments";
import { cleanupImplementations } from "../domains/implementations/cleanup";
import { cleanupRepositoryCheckouts } from "../domains/repositories/cleanup";
import { cleanupRolePreviews } from "../domains/access/impersonation";
import {
  cleanupDiagnostics,
  recordDiagnostic,
  runWithDiagnosticOperation,
} from "../domains/audit/diagnostics";

export default defineNitroPlugin(async (nitro) => {
  const storage = useStorage("assets:migrations");
  const keys = (await storage.getKeys()).filter((key) => key.endsWith(".sql"));
  if (!keys.length)
    throw new Error("Migrazioni database mancanti nel pacchetto.");
  const migrations = await Promise.all(
    keys.map(async (name) => ({
      name,
      sql: (await storage.getItem<string>(name)) || "",
    })),
  );
  const { version } = configureOrganizationMigrations(migrations);
  const pending = await getRootDatabase().query(
    "SELECT 1 FROM public.forgia_release WHERE version=$1",
    [version],
  );
  if (!pending.rowCount) throw new Error("Incomplete database upgrade");
  const roles = await getRootDatabase().query(
    "SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolname='forgia_app' AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls)",
  );
  if (!roles.rowCount)
    throw new Error("Unexpected application database privileges");
  const metrics = setInterval(reportDatabaseUsage, 60_000);
  metrics.unref();
  let cleanupRunning = false;
  const cleanup = setInterval(
    () => {
      if (cleanupRunning) return;
      cleanupRunning = true;
      void runWithDiagnosticOperation(
        { area: "database", name: "cleanup.sessions-and-interviews" },
        async () => {
          await getRootDatabase().query(
            `WITH limits AS (
      DELETE FROM forgia_rate_limit WHERE resets_at < now() - interval '1 day'
    ), sessions AS (
      DELETE FROM session WHERE "expiresAt" < now() - interval '1 day'
    ), verifications AS (
      DELETE FROM verification WHERE "expiresAt" < now() - interval '1 day'
    ), impersonation_previews AS (
      DELETE FROM public.forgia_impersonation_preview WHERE expires_at < now() - interval '1 day'
    ), recovery_tokens AS (
      DELETE FROM public.forgia_recovery_token
      WHERE expires_at < now() - interval '30 days'
         OR (used_at IS NOT NULL AND used_at < now() - interval '30 days')
         OR (revoked_at IS NOT NULL AND revoked_at < now() - interval '30 days')
    ) DELETE FROM "rateLimit" WHERE "lastRequest" < $1`,
            [Date.now() - 86400000],
          );
          await cleanupExpiredInterviews();
          await cleanupImplementations();
          await cleanupRepositoryCheckouts();
          await reencryptRotatedRecords();
          await evictIdleOrganizationPools();
          const monitorSettings = await getMonitorSettings({
            bypassCache: true,
          });
          await cleanupAuditLogs(monitorSettings.auditRetentionDays);
        },
        { missingContextReason: "Pulizia periodica schedulata in background." },
      )
        .catch((error) => {
          console.error("ForgIA: pulizia delle sessioni scadute non riuscita.");
          recordDiagnostic({
            source: "server",
            kind: "handled",
            event: "cleanup-sessions-failed",
            operation: {
              area: "database",
              name: "cleanup.sessions-and-interviews",
            },
            error,
            organizationId: null,
          });
        })
        .finally(() => {
          cleanupRunning = false;
        });

      void runWithDiagnosticOperation(
        { area: "database", name: "cleanup.rolePreviews" },
        async () => {
          await cleanupRolePreviews();
        },
        { missingContextReason: "Pulizia periodica schedulata in background." },
      ).catch(() => undefined);
      void runWithDiagnosticOperation(
        { area: "database", name: "cleanup.diagnostics" },
        async () => {
          await cleanupDiagnostics(getRootDatabase());
        },
        { missingContextReason: "Pulizia periodica schedulata in background." },
      ).catch((error) => {
        console.error("ForgIA: pulizia dei log tecnici non riuscita.");
        recordDiagnostic({
          source: "server",
          kind: "handled",
          event: "cleanup-diagnostics-failed",
          operation: { area: "database", name: "cleanup.diagnostics" },
          error,
          organizationId: null,
        });
      });
    },
    60 * 60 * 1000,
  );
  cleanup.unref();
  nitro.hooks.hook("close", async () => {
    clearInterval(metrics);
    clearInterval(cleanup);
    await closeDatabases();
  });
});
