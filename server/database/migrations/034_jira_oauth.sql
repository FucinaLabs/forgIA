-- OAuth state is single-use, bound to the person and the configured system.
CREATE TABLE forgia_jira_oauth_login (
  id uuid NOT NULL UNIQUE,
  state_hash text PRIMARY KEY CHECK (state_hash ~ '^[0-9a-f]{64}$'),
  owner_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  system_id uuid NOT NULL REFERENCES forgia_ticketing_system(id) ON DELETE CASCADE,
  system_revision integer NOT NULL,
  session_hash text NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','exchanging','connected','failed')),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes',
  UNIQUE (owner_id, system_id)
);

-- Jira OAuth JSON uses the existing per-person encrypted credential storage.
ALTER TABLE forgia_ticketing_system DROP CONSTRAINT forgia_ticketing_system_provider_check;
ALTER TABLE forgia_ticketing_system ADD CONSTRAINT forgia_ticketing_system_provider_check CHECK(provider IN ('redmine','gitlab','github','jira'));
ALTER TABLE forgia_ticketing_connection ADD COLUMN issue_type_id text;
