ALTER TABLE forgia_interview
  ADD COLUMN IF NOT EXISTS runtime_session_epoch integer NOT NULL DEFAULT 0;
DROP TABLE IF EXISTS forgia_repository_snapshot;
