CREATE TABLE IF NOT EXISTS forgia_user_favorite (
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  resource_type text NOT NULL CHECK (resource_type IN ('client', 'project')),
  resource_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, resource_type, resource_id)
);

CREATE INDEX IF NOT EXISTS forgia_user_favorite_user_created_idx
  ON forgia_user_favorite (user_id, created_at DESC);
