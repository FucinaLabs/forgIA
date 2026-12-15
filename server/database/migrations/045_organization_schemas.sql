ALTER TABLE public.forgia_organization DROP CONSTRAINT forgia_company_schema_name_check;
DO $$
DECLARE
  item record;
  target text;
BEGIN
  FOR item IN SELECT id, schema_name FROM public.forgia_organization ORDER BY id LOOP
    target := regexp_replace(item.schema_name, '^company_', 'organization_');
    IF target = item.schema_name OR EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = target) THEN
      RAISE EXCEPTION 'Cannot rename organization schema';
    END IF;
    EXECUTE format('ALTER SCHEMA %I RENAME TO %I', item.schema_name, target);
    UPDATE public.forgia_organization SET schema_name = target WHERE id = item.id;
  END LOOP;
END $$;
ALTER TABLE public.forgia_organization ADD CONSTRAINT forgia_organization_schema_name_check CHECK (schema_name ~ '^organization_[a-z0-9_]+$');
