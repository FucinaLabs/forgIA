DO $$
DECLARE
  target text := current_schema();
BEGIN
  IF target = 'public' THEN target := 'organization_default'; END IF;
  EXECUTE format('CREATE TRIGGER directory_name AFTER INSERT OR UPDATE OF name ON forgia_instance
    FOR EACH ROW EXECUTE FUNCTION public.forgia_directory_update(%L)', target);
  EXECUTE format('CREATE TRIGGER directory_photo AFTER INSERT OR UPDATE OF has_photo, content, revision
    ON forgia_organization_photo FOR EACH ROW EXECUTE FUNCTION public.forgia_directory_update(%L)', target);
END $$;
