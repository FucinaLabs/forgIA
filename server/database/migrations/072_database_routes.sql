ALTER TABLE public.forgia_organization
  ADD COLUMN database_key text NOT NULL DEFAULT 'local',
  ADD COLUMN maintenance boolean NOT NULL DEFAULT false;

CREATE TABLE public.forgia_release (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  version text NOT NULL
);
CREATE VIEW public.forgia_serving_organization AS
  SELECT o.* FROM public.forgia_organization o
  JOIN public.forgia_release r ON o.schema_version=r.version
  WHERE o.migration_state='ready' AND NOT o.maintenance AND o.database_key='local';
