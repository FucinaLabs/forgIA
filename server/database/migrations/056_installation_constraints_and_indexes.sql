-- Allow 'client' scope in role previews (matches startRolePreview in impersonation.ts),
-- and add indexes for installation cleanup/retention and audit queries.

ALTER TABLE public.forgia_role_preview
  DROP CONSTRAINT IF EXISTS forgia_role_preview_role_scope_check;

ALTER TABLE public.forgia_role_preview
  ADD CONSTRAINT forgia_role_preview_role_scope_check
  CHECK (role_scope IN ('installation', 'company', 'client', 'project'));

CREATE INDEX IF NOT EXISTS session_expires_at_idx
  ON public.session ("expiresAt");

CREATE INDEX IF NOT EXISTS verification_expires_at_idx
  ON public.verification ("expiresAt");

CREATE INDEX IF NOT EXISTS rate_limit_last_request_idx
  ON public."rateLimit" ("lastRequest");

CREATE INDEX IF NOT EXISTS forgia_rate_limit_resets_at_idx
  ON public.forgia_rate_limit (resets_at);

CREATE INDEX IF NOT EXISTS forgia_recovery_token_expires_at_idx
  ON public.forgia_recovery_token (expires_at);

CREATE INDEX IF NOT EXISTS forgia_installation_audit_created_at_idx
  ON public.forgia_installation_audit (created_at DESC);
