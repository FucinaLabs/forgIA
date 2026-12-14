import { closeDatabases, getRootDatabase } from "../lib/database";
import {
  configureCompanyMigrations,
  verifyCompanySchemas,
} from "../domains/companies/schema";
import { migrate } from "../lib/migrations";
import { cleanupExpiredInterviews } from "../domains/interviews/attachments";
import { cleanupDiagnostics } from "../domains/audit/diagnostics";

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
  configureCompanyMigrations(migrations);
  await migrate(getRootDatabase(), migrations);
  await verifyCompanySchemas();
  const cleanup = setInterval(
    () => {
      void getRootDatabase()
        .query(
          `WITH limits AS (
      DELETE FROM forgia_rate_limit WHERE resets_at < now() - interval '1 day'
    ), sessions AS (
      DELETE FROM session WHERE "expiresAt" < now() - interval '1 day'
    ), verifications AS (
      DELETE FROM verification WHERE "expiresAt" < now() - interval '1 day'
    ) DELETE FROM "rateLimit" WHERE "lastRequest" < $1`,
          [Date.now() - 86400000],
        )
        .then(() => cleanupExpiredInterviews())
        .catch(() =>
          console.error("ForgIA: pulizia delle sessioni scadute non riuscita."),
        );
      void cleanupDiagnostics(getRootDatabase()).catch(() =>
        console.error("ForgIA: pulizia dei log tecnici non riuscita."),
      );
    },
    60 * 60 * 1000,
  );
  cleanup.unref();
  nitro.hooks.hook("close", async () => {
    clearInterval(cleanup);
    await closeDatabases();
  });
});
