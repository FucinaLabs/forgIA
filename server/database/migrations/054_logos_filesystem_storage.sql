ALTER TABLE forgia_organization_photo
  ADD COLUMN IF NOT EXISTS has_photo boolean NOT NULL DEFAULT false;

UPDATE forgia_organization_photo
  SET has_photo = (content IS NOT NULL);

ALTER TABLE forgia_client_photo
  ADD COLUMN IF NOT EXISTS stored_on_disk boolean NOT NULL DEFAULT false;

ALTER TABLE forgia_project_photo
  ADD COLUMN IF NOT EXISTS stored_on_disk boolean NOT NULL DEFAULT false;
