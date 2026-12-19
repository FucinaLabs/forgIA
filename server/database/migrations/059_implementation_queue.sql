-- Installation-scoped persistent fair job queue for implementation runs (ADR-0011).
-- Prepared for multi-host extension via worker_id, lease_token, and lease_expires_at.

CREATE TABLE public.forgia_implementation_job (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES public.forgia_organization(id) ON DELETE CASCADE,
  project_id uuid NOT NULL,
  implementation_id uuid NOT NULL,
  owner_id text NOT NULL REFERENCES public."user"(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('initial', 'followup', 'resume')),
  state text NOT NULL DEFAULT 'queued' CHECK (
    state IN ('queued', 'running', 'completed', 'failed', 'cancelled')
  ),
  priority integer NOT NULL DEFAULT 0,
  worker_id text,
  lease_token uuid,
  lease_expires_at timestamptz,
  heartbeat_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
  retry_after timestamptz,
  cancel_requested boolean NOT NULL DEFAULT false,
  deadline_at timestamptz NOT NULL,
  error_code text,
  resume_from_seq integer NOT NULL DEFAULT 0 CHECK (resume_from_seq >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX forgia_implementation_job_active_unique_idx
  ON public.forgia_implementation_job (organization_id, implementation_id)
  WHERE state IN ('queued', 'running');

CREATE INDEX forgia_implementation_job_fair_queue_idx
  ON public.forgia_implementation_job (state, retry_after, priority DESC, created_at ASC)
  WHERE state = 'queued';

CREATE INDEX forgia_implementation_job_running_lease_idx
  ON public.forgia_implementation_job (lease_expires_at)
  WHERE state = 'running';

CREATE INDEX forgia_implementation_job_org_state_idx
  ON public.forgia_implementation_job (organization_id, state, owner_id);

CREATE INDEX forgia_implementation_job_impl_created_idx
  ON public.forgia_implementation_job (organization_id, implementation_id, created_at DESC);
