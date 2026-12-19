import {
  closeDatabases,
  evictIdleOrganizationPools,
  getRootDatabase,
} from "../lib/database";
import {
  configureOrganizationMigrations,
  verifyOrganizationSchemas,
} from "../domains/organizations/schema";
import { reencryptRotatedRecords } from "../domains/organizations/reencrypt";
import {
  cleanupAuditLogs,
  getMonitorSettings,
} from "../domains/audit/monitor-settings";
import { migrate } from "../lib/migrations";
import { cleanupExpiredInterviews } from "../domains/interviews/attachments";
import { cleanupImplementations } from "../domains/implementations/cleanup";
import { cleanupRepositoryCheckouts } from "../domains/repositories/cleanup";
import { cleanupRolePreviews } from "../domains/access/impersonation";
import {
  cleanupDiagnostics,
  encryptLegacyDiagnostics,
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
  configureOrganizationMigrations(migrations);
  await migrate(getRootDatabase(), migrations);
  try {
    await encryptLegacyDiagnostics(getRootDatabase());
  } catch (error) {
    recordDiagnostic({
      source: "server",
      kind: "unexpected",
      event: "startup-diagnostic-encryption-failed",
      operation: {
        area: "database",
        name: "startup.encrypt-legacy-diagnostics",
      },
      error,
      organizationId: null,
    });
    throw error;
  }
  try {
    await verifyOrganizationSchemas();
  } catch (error) {
    recordDiagnostic({
      source: "server",
      kind: "unexpected",
      event: "startup-organization-schemas-failed",
      operation: {
        area: "database",
        name: "startup.verify-organization-schemas",
      },
      error,
      organizationId: null,
    });
    throw error;
  }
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
    clearInterval(cleanup);
    await closeDatabases();
  });
});
