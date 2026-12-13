CREATE TABLE forgia_recovery_token (
  id uuid PRIMARY KEY,
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  reset_mfa boolean NOT NULL DEFAULT false,
  created_by text REFERENCES "user"(id) ON DELETE SET NULL,
  delivery_status text NOT NULL DEFAULT 'link' CHECK (delivery_status IN ('link', 'pending', 'sent', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX forgia_recovery_token_user_idx ON forgia_recovery_token(user_id);
