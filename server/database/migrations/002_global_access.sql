CREATE TABLE forgia_global_capability (id text PRIMARY KEY);
INSERT INTO forgia_global_capability (id) VALUES ('people.invite'), ('clients.create'), ('teams.create');

CREATE TABLE forgia_global_profile (
  id text PRIMARY KEY,
  name text NOT NULL UNIQUE,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0)
);
INSERT INTO forgia_global_profile (id, name) VALUES
  ('invitations', 'Gestione inviti'),
  ('clients', 'Creazione clienti'),
  ('teams', 'Creazione team');

CREATE TABLE forgia_global_profile_capability (
  profile_id text NOT NULL REFERENCES forgia_global_profile(id),
  capability_id text NOT NULL REFERENCES forgia_global_capability(id),
  PRIMARY KEY (profile_id, capability_id)
);
INSERT INTO forgia_global_profile_capability (profile_id, capability_id) VALUES
  ('invitations', 'people.invite'), ('clients', 'clients.create'), ('teams', 'teams.create');

CREATE TABLE forgia_global_person_profile (
  person_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  profile_id text NOT NULL REFERENCES forgia_global_profile(id),
  PRIMARY KEY (person_id, profile_id)
);
CREATE INDEX forgia_global_person_profile_profile_idx ON forgia_global_person_profile(profile_id);

CREATE TABLE forgia_global_person_capability (
  person_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  capability_id text NOT NULL REFERENCES forgia_global_capability(id),
  effect text NOT NULL CHECK (effect IN ('allow', 'deny')),
  PRIMARY KEY (person_id, capability_id)
);
CREATE TABLE forgia_global_access_state (
  person_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0)
);

ALTER TABLE forgia_audit ADD COLUMN details jsonb;
