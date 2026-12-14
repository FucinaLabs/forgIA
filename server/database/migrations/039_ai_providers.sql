ALTER TABLE forgia_ai_connection
  DROP CONSTRAINT IF EXISTS forgia_ai_connection_provider_check;

ALTER TABLE forgia_ai_connection
  ADD CONSTRAINT forgia_ai_connection_provider_check
  CHECK (provider IN ('openai-codex', 'anthropic', 'github-copilot', 'openai', 'google', 'opencode', 'openai-compatible'));

ALTER TABLE forgia_ai_connection
  ADD COLUMN IF NOT EXISTS base_url text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS forgia_ai_company_connection (
  provider text PRIMARY KEY CHECK (provider IN ('openai', 'google', 'opencode', 'openai-compatible')),
  credential_encrypted bytea NOT NULL,
  base_url text NOT NULL DEFAULT '',
  model text NOT NULL DEFAULT '',
  models jsonb NOT NULL DEFAULT '[]',
  is_default boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 0,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS forgia_ai_company_one_default
  ON forgia_ai_company_connection ((1)) WHERE is_default;

ALTER TABLE forgia_interview
  DROP CONSTRAINT IF EXISTS forgia_interview_provider_check;

ALTER TABLE forgia_interview
  ADD CONSTRAINT forgia_interview_provider_check
  CHECK (provider IN ('openai', 'anthropic', 'google', 'openai-codex', 'github-copilot', 'opencode', 'openai-compatible'));
