-- Remove automatic 7/30/60-day retention defaults and 30-day floor so
-- implementations, workspaces, and checkpoints can remain suspended and
-- resumable for months until explicit publication or deletion.
-- Value semantics:
--   - forgia_implementation_project_settings: NULL = inherit installation default, 0 = no auto-expiry (workspace: clean on push), 1..3650 = days.
--   - forgia_implementation: 0 = no auto-expiry (workspace: clean on push), 1..3650 = days.

DO $$
DECLARE
  rec record;
BEGIN
  FOR rec IN
    SELECT c.conrelid::regclass AS tbl, c.conname
    FROM pg_constraint c
    JOIN pg_class cl ON cl.oid = c.conrelid
    JOIN pg_namespace ns ON ns.oid = cl.relnamespace
    WHERE ns.nspname = current_schema()
      AND cl.relname IN ('forgia_implementation_project_settings', 'forgia_implementation')
      AND c.contype = 'c'
      AND (
        pg_get_constraintdef(c.oid) LIKE '%workspace_retention_days%'
        OR pg_get_constraintdef(c.oid) LIKE '%artifact_retention_pushed_days%'
        OR pg_get_constraintdef(c.oid) LIKE '%artifact_retention_unpushed_days%'
      )
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', rec.tbl, rec.conname);
  END LOOP;
END $$;

ALTER TABLE forgia_implementation_project_settings
  ADD CONSTRAINT forgia_impl_proj_ws_retention_check
    CHECK (workspace_retention_days IS NULL OR workspace_retention_days BETWEEN 0 AND 3650),
  ADD CONSTRAINT forgia_impl_proj_art_pushed_check
    CHECK (artifact_retention_pushed_days IS NULL OR artifact_retention_pushed_days BETWEEN 0 AND 3650),
  ADD CONSTRAINT forgia_impl_proj_art_unpushed_check
    CHECK (artifact_retention_unpushed_days IS NULL OR artifact_retention_unpushed_days BETWEEN 0 AND 3650);

ALTER TABLE forgia_implementation
  ALTER COLUMN workspace_retention_days SET DEFAULT 0,
  ALTER COLUMN artifact_retention_pushed_days SET DEFAULT 0,
  ALTER COLUMN artifact_retention_unpushed_days SET DEFAULT 0,
  ADD CONSTRAINT forgia_impl_ws_retention_check
    CHECK (workspace_retention_days BETWEEN 0 AND 3650),
  ADD CONSTRAINT forgia_impl_art_pushed_check
    CHECK (artifact_retention_pushed_days BETWEEN 0 AND 3650),
  ADD CONSTRAINT forgia_impl_art_unpushed_check
    CHECK (artifact_retention_unpushed_days BETWEEN 0 AND 3650);

-- Clear any pre-existing automatic expiry timestamps on unpublished implementations.
UPDATE forgia_implementation
SET workspace_expire_at = NULL,
    artifacts_expire_at = NULL
WHERE state <> 'pushed';
