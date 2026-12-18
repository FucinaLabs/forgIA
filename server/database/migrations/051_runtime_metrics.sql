CREATE TABLE IF NOT EXISTS public.forgia_runtime_turn_metric (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  organization_id uuid,
  project_id uuid,
  provider text NOT NULL,
  model text,
  outcome text NOT NULL CHECK (outcome IN ('succeeded', 'busy', 'timeout', 'failed')),
  error_code text,
  duration_ms integer NOT NULL CHECK (duration_ms >= 0),
  input_tokens integer NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens integer NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cache_read_tokens integer NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0),
  cache_write_tokens integer NOT NULL DEFAULT 0 CHECK (cache_write_tokens >= 0)
);

CREATE INDEX IF NOT EXISTS forgia_runtime_turn_metric_created_idx
  ON public.forgia_runtime_turn_metric (created_at DESC);

CREATE INDEX IF NOT EXISTS forgia_runtime_turn_metric_org_created_idx
  ON public.forgia_runtime_turn_metric (organization_id, created_at DESC);
