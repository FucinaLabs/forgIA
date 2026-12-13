CREATE TABLE forgia_impersonation_preview (
  session_id text PRIMARY KEY REFERENCES session(id) ON DELETE CASCADE,
  actor_id text NOT NULL REFERENCES "user"(id),
  target_id text NOT NULL REFERENCES "user"(id),
  company_id uuid NOT NULL REFERENCES forgia_company(id),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (actor_id <> target_id)
);
CREATE INDEX forgia_impersonation_preview_expiry ON forgia_impersonation_preview(expires_at);

CREATE TABLE forgia_impersonation_action (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id text NOT NULL REFERENCES "user"(id),
  target_id text NOT NULL REFERENCES "user"(id),
  company_id uuid NOT NULL REFERENCES forgia_company(id),
  method text NOT NULL,
  path text NOT NULL,
  status integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX forgia_impersonation_action_company_time ON forgia_impersonation_action(company_id,created_at DESC);
