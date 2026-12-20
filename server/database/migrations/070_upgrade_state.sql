ALTER TABLE public.forgia_organization
  ADD COLUMN schema_version text,
  ADD COLUMN migration_ms bigint,
  ADD COLUMN migration_state text NOT NULL DEFAULT 'pending'
    CHECK (migration_state IN ('pending','running','failed','ready'));
