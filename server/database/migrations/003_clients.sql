CREATE TABLE forgia_client (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 160 AND name = btrim(name)),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 4000),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  access_revision integer NOT NULL DEFAULT 0 CHECK (access_revision >= 0),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX forgia_client_unique_name ON forgia_client (lower(btrim(name)));

CREATE TABLE forgia_client_capability (
  id text PRIMARY KEY
);
INSERT INTO forgia_client_capability (id) VALUES
  ('client.update'), ('client.delete'), ('client.restore'), ('client.purge'),
  ('client.projects.create'), ('client.permissions.manage');

CREATE TABLE forgia_client_person_capability (
  client_id uuid NOT NULL REFERENCES forgia_client(id) ON DELETE CASCADE,
  person_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  capability_id text NOT NULL REFERENCES forgia_client_capability(id),
  PRIMARY KEY (client_id, person_id, capability_id)
);
CREATE INDEX forgia_client_person_access ON forgia_client_person_capability (person_id, client_id);
