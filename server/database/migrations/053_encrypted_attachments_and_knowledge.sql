ALTER TABLE forgia_interview_attachment
  ADD COLUMN IF NOT EXISTS stored_on_disk boolean NOT NULL DEFAULT false;

ALTER TABLE forgia_project_knowledge
  DROP CONSTRAINT IF EXISTS forgia_project_knowledge_content_check,
  ALTER COLUMN content DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS content_encrypted bytea,
  ADD COLUMN IF NOT EXISTS byte_length integer NOT NULL DEFAULT 0;

ALTER TABLE forgia_organization_knowledge
  DROP CONSTRAINT IF EXISTS forgia_organization_knowledge_content_check,
  ALTER COLUMN content DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS content_encrypted bytea,
  ADD COLUMN IF NOT EXISTS byte_length integer NOT NULL DEFAULT 0;
