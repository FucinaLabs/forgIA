-- Installation scope. A scheduler process and a workspace owner have different lifetimes.
ALTER TABLE public.forgia_implementation_job ADD COLUMN runner_id uuid;
UPDATE public.forgia_implementation_job SET runner_id='00000000-0000-4000-8000-000000000016' WHERE state IN ('queued','running');
ALTER TABLE public.forgia_implementation_step_cleanup ADD COLUMN runner_id uuid;
CREATE INDEX forgia_job_runner_load ON public.forgia_implementation_job (runner_id)
  WHERE state = 'running';
