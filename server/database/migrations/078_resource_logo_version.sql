-- Organization scope. A null file_id retains the original resource path.
ALTER TABLE forgia_client_photo ADD COLUMN file_id uuid;
ALTER TABLE forgia_project_photo ADD COLUMN file_id uuid;
