import { createHash } from "node:crypto";
import { migrate } from "../../lib/migrations";
import { getOrganizationDatabase } from "../../lib/database";
import type pg from "pg";
import { getRootDatabase } from "../../lib/database";

export const defaultOrganizationId = "00000000-0000-4000-8000-000000000001";
let expectedBusinessMigrations = 0;
let businessMigrations: { name: string; sql: string }[] = [];
export function configureOrganizationMigrations(
  migrations: { name: string; sql: string }[],
) {
  // Every migration must explicitly declare whether it belongs to company business data or the installation.
  const companyNames = new Set([
    "001_identity.sql",
    "002_global_access.sql",
    "003_clients.sql",
    "004_teams.sql",
    "005_projects.sql",
    "008_client_photos.sql",
    "009_resource_logos.sql",
    "010_company_smtp.sql",
    "011_remove_teams.sql",
    "013_project_repositories.sql",
    "014_repository_snapshots.sql",
    "015_ticketing.sql",
    "017_company_ticketing_systems.sql",
    "018_role_names.sql",
    "019_default_roles.sql",
    "020_gitlab_ticketing.sql",
    "021_github_ticketing.sql",
    "022_unified_roles.sql",
    "023_editable_system_roles.sql",
    "026_section_visibility.sql",
    "027_project_admin_cross_scope.sql",
    "028_person_cross_scope.sql",
    "029_fixed_roles.sql",
    "030_person_deletion_company.sql",
    "032_interviews.sql",
    "033_personal_ai.sql",
    "034_jira_oauth.sql",
    "035_interview_attachments.sql",
    "036_project_knowledge.sql",
    "038_user_favorites.sql",
    "039_ai_providers.sql",
    "040_interview_usage.sql",
    "044_organization_photos.sql",
    "046_native_pi_interviews.sql",
    "047_interview_session_cleanup.sql",
    "048_ai_exclusions.sql",
    "049_session_cleanup_retry.sql",
    "050_organization_description.sql",
    "052_organization_knowledge.sql",
    "053_encrypted_attachments_and_knowledge.sql",
    "054_logos_filesystem_storage.sql",
    "055_schema_integrity_and_cleanup_indexes.sql",
    "058_implementations.sql",
    "060_implementation_unlimited_retention.sql",
    "062_implementation_repository_source.sql",
    "064_implementation_workspace_versions.sql",
    "066_implementation_execution_access.sql",
    "067_implementation_recovery_index.sql",
  ]);
  expectedBusinessMigrations = companyNames.size;
  const installationNames = new Set([
    "006_companies.sql",
    "007_installation_audit.sql",
    "012_repository_registry.sql",
    "016_ticketing_policy.sql",
    "024_impersonation_preview.sql",
    "025_role_impersonation.sql",
    "031_person_deletion_installation.sql",
    "037_account_recovery.sql",
    "041_diagnostics.sql",
    "042_diagnostic_encryption.sql",
    "043_organizations.sql",
    "045_organization_schemas.sql",
    "051_runtime_metrics.sql",
    "056_installation_constraints_and_indexes.sql",
    "057_monitor_settings.sql",
    "059_implementation_queue.sql",
    "061_implementation_job_queue_timeout.sql",
    "063_implementation_step_identity.sql",
    "065_implementation_step_cleanup.sql",
  ]);
  if (
    migrations.some(
      (m) => !companyNames.has(m.name) && !installationNames.has(m.name),
    )
  )
    throw new Error(
      "Declare the scope of each new migration in configureOrganizationMigrations",
    );
  businessMigrations = migrations
    .filter((m) => companyNames.has(m.name))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((m) => ({
      name: m.name,
      sql: (m.name.startsWith("001_")
        ? m.sql.slice(m.sql.indexOf("CREATE TABLE forgia_instance"))
        : m.sql
      ).replaceAll('REFERENCES "user"(id)', 'REFERENCES public."user"(id)'),
    }));
}
export async function initializeOrganization(
  client: pg.PoolClient,
  id: string,
  schema: string,
  name: string,
  description = "",
) {
  if (!/^organization_[a-z0-9_]+$/.test(schema) || !/^[a-f0-9-]{36}$/.test(id))
    throw new Error("Invalid company schema");
  if (
    !expectedBusinessMigrations ||
    businessMigrations.length !== expectedBusinessMigrations
  )
    throw new Error("Missing company migrations");
  await client.query(`CREATE SCHEMA "${schema}"`);
  await client.query(`SET LOCAL search_path TO "${schema}"`);
  await client.query(`CREATE VIEW "user" AS
    SELECT u.id,u.name,u.email,u."emailVerified",u.image,u."createdAt",u."updatedAt",u."twoFactorEnabled",
      (u."isAdmin" OR coalesce(m.is_admin,false)) AS "isAdmin", u."isAdmin" AS "isInstallationAdmin"
    FROM public."user" u LEFT JOIN public.forgia_organization_member m
    ON m.person_id=u.id AND m.organization_id='${id}' WHERE u."isAdmin" OR m.person_id IS NOT NULL`);
  await client.query(
    "CREATE TABLE forgia_migration(name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())",
  );
  for (const migration of businessMigrations) {
    await client.query(migration.sql);
    await client.query(
      "INSERT INTO forgia_migration(name,checksum) VALUES($1,$2)",
      [
        migration.name,
        createHash("sha256").update(migration.sql).digest("hex"),
      ],
    );
  }
  await client.query(
    "INSERT INTO forgia_instance(id,name,description) VALUES(1,$1,$2)",
    [name, description],
  );
  await client.query("SET LOCAL search_path TO public");
}
// Used only for registry display; schema identifiers originate in the validated registry.
export async function companyName(schema: string) {
  if (!/^organization_[a-z0-9_]+$/.test(schema))
    throw new Error("Invalid company schema");
  const business = schema === "organization_default" ? "public" : schema;
  return (
    (
      await getRootDatabase().query(
        `SELECT name FROM "${business}".forgia_instance WHERE id=1`,
      )
    ).rows[0]?.name || "ForgIA"
  );
}

export async function verifyOrganizationSchemas() {
  const companies = (
    await getRootDatabase().query<{ id: string; schema_name: string }>(
      "SELECT id,schema_name FROM public.forgia_organization WHERE schema_name <> 'organization_default'",
    )
  ).rows;
  for (const company of companies)
    await migrate(
      getOrganizationDatabase(company.id, company.schema_name),
      businessMigrations,
    );
}
