-- Organization scope. NULL preserves legacy inline data and organization.enc.
ALTER TABLE forgia_organization_photo ADD COLUMN file_id uuid;
