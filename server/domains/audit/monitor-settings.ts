import { getRootDatabase } from "../../lib/database";
import type {
  MonitorSettings,
  MonitorSettingsPatch,
} from "../../../shared/schemas/monitor-settings";

const DEFAULT_MONITOR_SETTINGS: MonitorSettings = {
  auditEnabled: true,
  diagnosticsEnabled: false,
  metricsEnabled: false,
  auditRetentionDays: 365,
  diagnosticsRetentionDays: 30,
  metricsRetentionDays: 30,
};

const CACHE_TTL_MS = 5000;
let cached: { value: MonitorSettings; expiresAt: number } | null = null;

interface MonitorSettingsRow {
  audit_enabled: boolean;
  diagnostics_enabled: boolean;
  metrics_enabled: boolean;
  audit_retention_days: number | null;
  diagnostics_retention_days: number | null;
  metrics_retention_days: number | null;
}

function mapRow(row: MonitorSettingsRow | undefined): MonitorSettings {
  if (!row) return { ...DEFAULT_MONITOR_SETTINGS };
  return {
    auditEnabled: row.audit_enabled,
    diagnosticsEnabled: row.diagnostics_enabled,
    metricsEnabled: row.metrics_enabled,
    auditRetentionDays: row.audit_retention_days,
    diagnosticsRetentionDays: row.diagnostics_retention_days,
    metricsRetentionDays: row.metrics_retention_days,
  };
}

export async function getMonitorSettings(
  options: { bypassCache?: boolean } = {},
): Promise<MonitorSettings> {
  const now = Date.now();
  if (!options.bypassCache && cached && cached.expiresAt > now) {
    return cached.value;
  }
  try {
    const db = getRootDatabase();
    const res = await db.query<MonitorSettingsRow>(
      `SELECT
        audit_enabled,
        diagnostics_enabled,
        metrics_enabled,
        audit_retention_days,
        diagnostics_retention_days,
        metrics_retention_days
      FROM public.forgia_monitor_settings
      WHERE id = 1`,
    );
    const value = mapRow(res.rows[0]);
    cached = { value, expiresAt: now + CACHE_TTL_MS };
    return value;
  } catch {
    return cached?.value ?? { ...DEFAULT_MONITOR_SETTINGS };
  }
}

export async function updateMonitorSettings(
  patch: MonitorSettingsPatch,
): Promise<MonitorSettings> {
  const current = await getMonitorSettings({ bypassCache: true });
  const next: MonitorSettings = {
    auditEnabled: patch.auditEnabled ?? current.auditEnabled,
    diagnosticsEnabled: patch.diagnosticsEnabled ?? current.diagnosticsEnabled,
    metricsEnabled: patch.metricsEnabled ?? current.metricsEnabled,
    auditRetentionDays:
      patch.auditRetentionDays !== undefined
        ? patch.auditRetentionDays
        : current.auditRetentionDays,
    diagnosticsRetentionDays:
      patch.diagnosticsRetentionDays !== undefined
        ? patch.diagnosticsRetentionDays
        : current.diagnosticsRetentionDays,
    metricsRetentionDays:
      patch.metricsRetentionDays !== undefined
        ? patch.metricsRetentionDays
        : current.metricsRetentionDays,
  };
  const db = getRootDatabase();
  const res = await db.query<MonitorSettingsRow>(
    `INSERT INTO public.forgia_monitor_settings (
      id,
      audit_enabled,
      diagnostics_enabled,
      metrics_enabled,
      audit_retention_days,
      diagnostics_retention_days,
      metrics_retention_days,
      updated_at
    ) VALUES (1, $1, $2, $3, $4, $5, $6, now())
    ON CONFLICT (id) DO UPDATE SET
      audit_enabled = EXCLUDED.audit_enabled,
      diagnostics_enabled = EXCLUDED.diagnostics_enabled,
      metrics_enabled = EXCLUDED.metrics_enabled,
      audit_retention_days = EXCLUDED.audit_retention_days,
      diagnostics_retention_days = EXCLUDED.diagnostics_retention_days,
      metrics_retention_days = EXCLUDED.metrics_retention_days,
      updated_at = now()
    RETURNING
      audit_enabled,
      diagnostics_enabled,
      metrics_enabled,
      audit_retention_days,
      diagnostics_retention_days,
      metrics_retention_days`,
    [
      next.auditEnabled,
      next.diagnosticsEnabled,
      next.metricsEnabled,
      next.auditRetentionDays,
      next.diagnosticsRetentionDays,
      next.metricsRetentionDays,
    ],
  );
  const value = mapRow(res.rows[0]);
  cached = { value, expiresAt: Date.now() + CACHE_TTL_MS };
  return value;
}

export async function cleanupAuditLogs(retentionDays: number | null) {
  if (retentionDays === null) return;
  const db = getRootDatabase();
  await db.query(
    "DELETE FROM public.forgia_installation_audit WHERE created_at < now() - make_interval(days => $1)",
    [retentionDays],
  );
  const orgs = (
    await db.query<{ id: string; schema_name: string }>(
      "SELECT id, schema_name FROM public.forgia_organization",
    )
  ).rows;
  for (const org of orgs) {
    if (!/^organization_[a-z0-9_]+$/.test(org.schema_name)) continue;
    await db.query(
      `DELETE FROM "${org.schema_name}".forgia_audit WHERE created_at < now() - make_interval(days => $1)`,
      [retentionDays],
    );
  }
}
