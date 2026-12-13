CREATE TABLE IF NOT EXISTS forgia_project_knowledge (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES forgia_project(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 160),
  category text NOT NULL DEFAULT 'other'
    CHECK (category IN ('architecture', 'domain', 'decisions', 'conventions', 'other')),
  content text NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 65536),
  enabled boolean NOT NULL DEFAULT true,
  created_by text NOT NULL,
  updated_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS forgia_project_knowledge_project_title_uidx
  ON forgia_project_knowledge (project_id, lower(btrim(title)));

CREATE INDEX IF NOT EXISTS forgia_project_knowledge_project_enabled_idx
  ON forgia_project_knowledge (project_id, enabled, updated_at DESC);

ALTER TABLE forgia_interview
  ADD COLUMN IF NOT EXISTS use_project_knowledge boolean NOT NULL DEFAULT true;
