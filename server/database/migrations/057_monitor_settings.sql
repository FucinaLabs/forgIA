-- Installation-level toggles and retention settings for Audit, Diagnostics, and Metrics.
CREATE TABLE IF NOT EXISTS public.forgia_monitor_settings (
  id integer PRIMARY KEY CHECK (id = 1),
  audit_enabled boolean NOT NULL DEFAULT true,
  diagnostics_enabled boolean NOT NULL DEFAULT false,
  metrics_enabled boolean NOT NULL DEFAULT false,
  audit_retention_days integer CHECK (audit_retention_days IS NULL OR (audit_retention_days >= 1 AND audit_retention_days <= 3650)),
  diagnostics_retention_days integer CHECK (diagnostics_retention_days IS NULL OR (diagnostics_retention_days >= 1 AND diagnostics_retention_days <= 3650)),
  metrics_retention_days integer CHECK (metrics_retention_days IS NULL OR (metrics_retention_days >= 1 AND metrics_retention_days <= 3650)),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);

INSERT INTO public.forgia_monitor_settings (
  id,
  audit_enabled,
  diagnostics_enabled,
  metrics_enabled,
  audit_retention_days,
  diagnostics_retention_days,
  metrics_retention_days
) VALUES (1, true, false, false, 365, 30, 30)
ON CONFLICT (id) DO NOTHING;
