-- Store the job execution timeout separately so queue wait time does not consume
-- the configured timeout before a worker actually claims and starts the job.
ALTER TABLE public.forgia_implementation_job
  ADD COLUMN IF NOT EXISTS timeout_ms integer
    CHECK (timeout_ms IS NULL OR (timeout_ms BETWEEN 60000 AND 28800000));
