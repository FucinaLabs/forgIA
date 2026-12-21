import {
  getRootDatabase,
  getSchedulerOrganization,
  transaction,
} from "../../lib/database";
import { pruneLogoFiles } from "../../lib/file-storage";
import { getConfig } from "../../lib/config";
import {
  dueOrganizations,
  finishWork,
  schedulePolicyChange,
} from "../../lib/periodic";
import { cleanupExpiredInterviews } from "../interviews/attachments";
import { cleanupImplementations } from "../implementations/cleanup";
import { getMonitorSettings } from "../audit/monitor-settings";
import { recordDiagnostic } from "../audit/diagnostics";
import { reencryptRotatedRecords } from "./reencrypt";

export async function runHousekeeping() {
  const root = getRootDatabase();
  const { auditRetentionDays: days } = await getMonitorSettings({
    bypassCache: true,
  });
  await schedulePolicyChange(
    root,
    JSON.stringify([getConfig().encryption.activeKeyId, days]),
  );
  let budget = 100;
  for (const org of await dueOrganizations(root)) {
    try {
      budget = await cleanupExpiredInterviews(org, budget);
      await cleanupImplementations(org);
      const updated = await reencryptRotatedRecords(org);
      const db = getSchedulerOrganization(
        org.id,
        org.schema_name,
        org.database_key,
      );
      await transaction(async (client) => {
        // An upload may have already staged its file without committing the
        // new pointer. Skip a busy row and leave it to the next sweep.
        const {
          rows: [photo],
        } = await client.query<{ file_id: string | null; has_photo: boolean }>(
          "SELECT file_id,has_photo FROM forgia_organization_photo WHERE id=1 FOR UPDATE SKIP LOCKED",
        );
        if (!photo) return;
        const keep = new Set<string>();
        if (photo.has_photo)
          keep.add(
            photo.file_id
              ? `organization-${photo.file_id}.enc`
              : "organization.enc",
          );
        await pruneLogoFiles(org.id, "organization", keep);
        for (const [kind, sql] of [
          [
            "projects",
            "SELECT coalesce(file_id,project_id) AS id FROM forgia_project_photo WHERE stored_on_disk",
          ],
          [
            "clients",
            "SELECT coalesce(file_id,client_id) AS id FROM forgia_client_photo WHERE stored_on_disk",
          ],
        ] as const) {
          const { rows } = await client.query<{ id: string }>(sql);
          await pruneLogoFiles(
            org.id,
            kind,
            new Set(rows.map((r) => r.id + ".enc")),
          );
        }
      }, db);
      if (days !== null)
        await db.query(
          "DELETE FROM forgia_audit WHERE created_at<now()-make_interval(days=>$1)",
          [days],
        );
      // Rows with a future expiry need another visit even without new writes.
      // Keep a slow reconciliation for orphan files and locked encryption rows.
      const { rows } = await db.query(
        `SELECT EXISTS(SELECT FROM forgia_interview
        UNION ALL SELECT FROM forgia_interview_session_cleanup
        UNION ALL SELECT FROM forgia_invitation WHERE accepted_at IS NULL
        UNION ALL SELECT FROM forgia_ai_login
        UNION ALL SELECT FROM forgia_jira_oauth_login
        UNION ALL SELECT FROM forgia_implementation_cleanup
        UNION ALL SELECT FROM forgia_implementation WHERE workspace_expire_at IS NOT NULL OR artifacts_expire_at IS NOT NULL
        UNION ALL SELECT FROM forgia_audit WHERE $1::integer IS NOT NULL) AS pending`,
        [days],
      );
      await finishWork(
        root,
        org,
        updated ? 60 : rows[0].pending ? 3600 : 86400,
      );
    } catch (error) {
      await finishWork(root, org, 300);
      recordDiagnostic({
        source: "server",
        kind: "handled",
        event: "cleanup-sessions-failed",
        operation: { area: "database", name: "cleanup.organization" },
        error,
        organizationId: org.id,
      });
    }
  }
}
