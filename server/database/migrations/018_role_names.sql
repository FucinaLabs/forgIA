-- Company scope. Existing names remain translatable; custom names are user data.
ALTER TABLE forgia_global_profile ADD COLUMN custom_name boolean NOT NULL DEFAULT false;
ALTER TABLE forgia_project_profile ADD COLUMN custom_name boolean NOT NULL DEFAULT false;
