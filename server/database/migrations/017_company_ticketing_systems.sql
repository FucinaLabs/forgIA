-- Company systems and personal credentials are independent of project associations.
INSERT INTO forgia_global_capability(id) VALUES('ticketing.systems.manage');
INSERT INTO forgia_global_profile(id,name) VALUES('ticketing_systems','Gestione sistemi ticketing');
INSERT INTO forgia_global_profile_capability(profile_id,capability_id) VALUES('ticketing_systems','ticketing.systems.manage');
CREATE TABLE forgia_ticketing_system (
 id uuid PRIMARY KEY, provider text NOT NULL CHECK(provider='redmine'), name text NOT NULL,
 url text NOT NULL, revision integer NOT NULL DEFAULT 0
);
-- Preserve each previous credential scope exactly, including different personal keys for one URL.
INSERT INTO forgia_ticketing_system(id,provider,name,url) SELECT id,provider,name,url FROM forgia_ticketing_connection;
ALTER TABLE forgia_ticketing_connection ADD COLUMN system_id uuid;
UPDATE forgia_ticketing_connection SET system_id=id;
ALTER TABLE forgia_ticketing_connection ALTER COLUMN system_id SET NOT NULL;
ALTER TABLE forgia_ticketing_connection ADD FOREIGN KEY(system_id) REFERENCES forgia_ticketing_system(id) ON DELETE RESTRICT;
ALTER TABLE forgia_ticketing_credential DROP CONSTRAINT forgia_ticketing_credential_connection_id_fkey;
ALTER TABLE forgia_ticketing_credential RENAME COLUMN connection_id TO system_id;
ALTER TABLE forgia_ticketing_credential ADD FOREIGN KEY(system_id) REFERENCES forgia_ticketing_system(id) ON DELETE CASCADE;
ALTER TABLE forgia_ticketing_connection DROP COLUMN provider, DROP COLUMN name, DROP COLUMN url;
ALTER TABLE forgia_ticketing_connection ADD CONSTRAINT forgia_ticketing_project_system_unique UNIQUE(project_id,system_id,external_project);
