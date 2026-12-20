ALTER TABLE public.forgia_organization
  ADD COLUMN display_name text NOT NULL DEFAULT 'ForgIA',
  ADD COLUMN has_photo boolean NOT NULL DEFAULT false,
  ADD COLUMN photo_revision integer NOT NULL DEFAULT 0;

CREATE FUNCTION public.forgia_directory_update() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'forgia_instance' THEN
    UPDATE public.forgia_organization SET display_name = NEW.name
      WHERE schema_name = TG_ARGV[0];
  ELSE
    UPDATE public.forgia_organization
      SET has_photo = NEW.has_photo OR NEW.content IS NOT NULL, photo_revision = NEW.revision
      WHERE schema_name = TG_ARGV[0];
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing organization directory entry'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.forgia_directory_update() FROM PUBLIC;
