ALTER TABLE public.forgia_diagnostic
  ADD COLUMN company_id uuid REFERENCES public.forgia_company(id),
  ADD COLUMN details_encrypted bytea,
  ADD CONSTRAINT diagnostic_no_plaintext CHECK (details = '{}'::jsonb) NOT VALID;
CREATE INDEX forgia_diagnostic_company_idx
  ON public.forgia_diagnostic (company_id, id DESC);
