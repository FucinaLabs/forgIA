-- A role preview is a short-lived, loginless person. The actor keeps the real session.
CREATE TABLE forgia_role_preview (
  session_id text PRIMARY KEY REFERENCES session(id) ON DELETE CASCADE,
  actor_id text NOT NULL REFERENCES "user"(id),
  synthetic_id text NOT NULL UNIQUE REFERENCES "user"(id) CHECK (synthetic_id LIKE 'preview:%'),
  company_id uuid NOT NULL REFERENCES forgia_company(id),
  role_scope text NOT NULL CHECK (role_scope IN ('installation','company','project')),
  role_id text NOT NULL,
  role_name text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (actor_id <> synthetic_id)
);
CREATE INDEX forgia_role_preview_expiry ON forgia_role_preview(expires_at);
