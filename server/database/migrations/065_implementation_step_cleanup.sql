-- Installation scope. Survives job/tenant deletion until scratch removal.
CREATE TABLE public.forgia_implementation_step_cleanup (
  step_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  project_id uuid NOT NULL,
  job_id uuid NOT NULL,
  attempt integer NOT NULL CHECK (attempt > 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes'
);
CREATE INDEX forgia_implementation_step_cleanup_due_idx
  ON public.forgia_implementation_step_cleanup (next_attempt_at);
