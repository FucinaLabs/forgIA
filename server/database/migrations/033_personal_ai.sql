CREATE TABLE forgia_ai_connection (
  owner_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK(provider IN ('openai-codex','anthropic','github-copilot')),
  credential_encrypted bytea NOT NULL,
  model text NOT NULL DEFAULT '',
  models jsonb NOT NULL DEFAULT '[]',
  is_default boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 0,
  lease_id uuid,
  lease_until timestamptz,
  PRIMARY KEY(owner_id,provider)
);
CREATE UNIQUE INDEX forgia_ai_one_default ON forgia_ai_connection(owner_id) WHERE is_default;
CREATE TABLE forgia_ai_login (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  provider text NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT now()+interval '10 minutes',
  UNIQUE(owner_id,provider)
);
-- Existing conversations retain their provider/model metadata. New turns require a personal subscription connection.
ALTER TABLE forgia_interview DROP CONSTRAINT forgia_interview_provider_check;
ALTER TABLE forgia_interview ADD CHECK(provider IN ('openai','anthropic','google','openai-codex','github-copilot'));
