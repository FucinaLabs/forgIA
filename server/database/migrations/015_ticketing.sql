INSERT INTO forgia_project_capability(id) VALUES('project.ticketing.manage');
INSERT INTO forgia_project_profile(id,name) VALUES('ticketing','Gestione ticketing');
INSERT INTO forgia_project_profile_capability(profile_id,capability_id) VALUES('ticketing','project.ticketing.manage');
CREATE TABLE forgia_ticketing_connection (
 id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES forgia_project(id) ON DELETE CASCADE,
 provider text NOT NULL CHECK(provider='redmine'), name text NOT NULL,
 url text NOT NULL, external_project text NOT NULL, revision integer NOT NULL DEFAULT 0,
 UNIQUE(project_id,provider,url,external_project)
);
CREATE TABLE forgia_ticketing_credential (
 connection_id uuid NOT NULL REFERENCES forgia_ticketing_connection(id) ON DELETE CASCADE,
 person_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
 key_encrypted bytea NOT NULL, PRIMARY KEY(connection_id,person_id)
);
