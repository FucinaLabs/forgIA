CREATE TABLE IF NOT EXISTS public.forgia_diagnostic (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL CHECK (source IN ('server', 'interview')),
  reference_id uuid,
  event text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS forgia_diagnostic_reference_idx
  ON public.forgia_diagnostic (reference_id, id DESC);
CREATE INDEX IF NOT EXISTS forgia_diagnostic_created_idx
  ON public.forgia_diagnostic (created_at);
