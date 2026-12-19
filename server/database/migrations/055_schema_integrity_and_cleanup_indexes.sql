-- Fix NOT NULL mismatches with filesystem-stored logos (054) and person removal (036/052),
-- and add indexes for cleanup/retention and audit queries.

ALTER TABLE forgia_client_photo
  ALTER COLUMN content DROP NOT NULL;

ALTER TABLE forgia_project_photo
  ALTER COLUMN content DROP NOT NULL;

ALTER TABLE forgia_project_knowledge
  ALTER COLUMN created_by DROP NOT NULL,
  ALTER COLUMN updated_by DROP NOT NULL;

ALTER TABLE forgia_organization_knowledge
  ALTER COLUMN created_by DROP NOT NULL,
  ALTER COLUMN updated_by DROP NOT NULL;

CREATE INDEX IF NOT EXISTS forgia_audit_created_at_idx
  ON forgia_audit (created_at DESC);

CREATE INDEX IF NOT EXISTS forgia_invitation_expires_at_idx
  ON forgia_invitation (expires_at);

CREATE INDEX IF NOT EXISTS forgia_interview_expires_at_idx
  ON forgia_interview (expires_at)
  WHERE expires_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS forgia_interview_project_id_idx
  ON forgia_interview (project_id);
