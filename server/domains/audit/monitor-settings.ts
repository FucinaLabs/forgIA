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
  } catch (error) {
    // Never purge on the basis of fallback retention values.
    if (options.bypassCache) throw error;
    return cached?.value ?? { ...DEFAULT_MONITOR_SETTINGS };
  }
}

export async function updateMonitorSettings(
  patch: MonitorSettingsPatch,
): Promise<MonitorSettings> {
  const next = { ...DEFAULT_MONITOR_SETTINGS, ...patch };
  // Merge against the locked row. A null retention explicitly removes the time limit.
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
      audit_enabled = CASE WHEN $7::jsonb ? 'auditEnabled' THEN EXCLUDED.audit_enabled ELSE forgia_monitor_settings.audit_enabled END,
      diagnostics_enabled = CASE WHEN $7::jsonb ? 'diagnosticsEnabled' THEN EXCLUDED.diagnostics_enabled ELSE forgia_monitor_settings.diagnostics_enabled END,
      metrics_enabled = CASE WHEN $7::jsonb ? 'metricsEnabled' THEN EXCLUDED.metrics_enabled ELSE forgia_monitor_settings.metrics_enabled END,
      audit_retention_days = CASE WHEN $7::jsonb ? 'auditRetentionDays' THEN EXCLUDED.audit_retention_days ELSE forgia_monitor_settings.audit_retention_days END,
      diagnostics_retention_days = CASE WHEN $7::jsonb ? 'diagnosticsRetentionDays' THEN EXCLUDED.diagnostics_retention_days ELSE forgia_monitor_settings.diagnostics_retention_days END,
      metrics_retention_days = CASE WHEN $7::jsonb ? 'metricsRetentionDays' THEN EXCLUDED.metrics_retention_days ELSE forgia_monitor_settings.metrics_retention_days END,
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
      JSON.stringify(patch),
    ],
  );
  const value = mapRow(res.rows[0]);
  cached = null;
  return value;
}

export async function cleanupAuditLogs(retentionDays: number | null) {
  if (retentionDays === null) return;
  const db = getRootDatabase();
  await db.query(
    "DELETE FROM public.forgia_installation_audit WHERE created_at < now() - make_interval(days => $1)",
    [retentionDays],
  );
}
