-- Better Auth 1.7.28 core + twoFactor, with ForgIA's immutable authorization fields.
CREATE TABLE "user" (
  id text PRIMARY KEY, name text NOT NULL, email text NOT NULL UNIQUE,
  "emailVerified" boolean NOT NULL DEFAULT false, image text,
  "createdAt" timestamptz NOT NULL DEFAULT now(), "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "twoFactorEnabled" boolean NOT NULL DEFAULT false, "isAdmin" boolean NOT NULL DEFAULT false,
  CONSTRAINT normalized_email CHECK (email = lower(email))
);
CREATE TABLE session (
  id text PRIMARY KEY, "expiresAt" timestamptz NOT NULL, token text NOT NULL UNIQUE,
  "createdAt" timestamptz NOT NULL DEFAULT now(), "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "ipAddress" text, "userAgent" text, "userId" text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  "mfaVerified" boolean NOT NULL DEFAULT false
);
CREATE INDEX "session_userId_idx" ON session ("userId");
CREATE TABLE account (
  id text PRIMARY KEY, "accountId" text NOT NULL, "providerId" text NOT NULL,
  "userId" text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  "accessToken" text, "refreshToken" text, "idToken" text,
  "accessTokenExpiresAt" timestamptz, "refreshTokenExpiresAt" timestamptz, scope text, password text,
  "createdAt" timestamptz NOT NULL DEFAULT now(), "updatedAt" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("providerId", "accountId")
);
CREATE INDEX "account_userId_idx" ON account ("userId");
CREATE TABLE verification (
  id text PRIMARY KEY, identifier text NOT NULL, value text NOT NULL, "expiresAt" timestamptz NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now(), "updatedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX verification_identifier_idx ON verification (identifier);
CREATE TABLE "twoFactor" (
  id text PRIMARY KEY, secret text NOT NULL, "backupCodes" text NOT NULL,
  "userId" text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  verified boolean DEFAULT true, "failedVerificationCount" integer DEFAULT 0, "lockedUntil" timestamptz
);
CREATE INDEX "twoFactor_secret_idx" ON "twoFactor" (secret);
CREATE INDEX "twoFactor_userId_idx" ON "twoFactor" ("userId");
CREATE TABLE "rateLimit" (id text PRIMARY KEY, key text NOT NULL UNIQUE, count integer NOT NULL, "lastRequest" bigint NOT NULL);

CREATE TABLE forgia_instance (
  id integer PRIMARY KEY CHECK (id = 1), name text NOT NULL,
  invitation_ttl_hours integer NOT NULL DEFAULT 48 CHECK (invitation_ttl_hours BETWEEN 1 AND 720),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE forgia_invitation (
  id uuid PRIMARY KEY, email text NOT NULL CHECK (email = lower(email)), token_hash text NOT NULL UNIQUE,
  invited_by text NOT NULL REFERENCES "user"(id), created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL, accepted_at timestamptz, revoked_at timestamptz,
  delivery_status text NOT NULL DEFAULT 'link' CHECK (delivery_status IN ('link', 'pending', 'sent', 'failed'))
);
CREATE INDEX forgia_invitation_email_idx ON forgia_invitation(email);
CREATE TABLE forgia_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id text REFERENCES "user"(id), action text NOT NULL, target_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE forgia_rate_limit (
  key text PRIMARY KEY, count integer NOT NULL, resets_at timestamptz NOT NULL
);
