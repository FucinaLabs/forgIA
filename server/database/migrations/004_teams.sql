CREATE TABLE forgia_team (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 160 AND name = btrim(name)),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  access_revision integer NOT NULL DEFAULT 0 CHECK (access_revision >= 0),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX forgia_team_name ON forgia_team (lower(name), id);
CREATE TABLE forgia_team_member (
  team_id uuid NOT NULL REFERENCES forgia_team(id) ON DELETE CASCADE,
  person_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  PRIMARY KEY (team_id, person_id)
);
CREATE INDEX forgia_team_person_membership ON forgia_team_member (person_id, team_id);
CREATE TABLE forgia_team_link (
  parent_id uuid NOT NULL REFERENCES forgia_team(id) ON DELETE RESTRICT,
  child_id uuid NOT NULL REFERENCES forgia_team(id) ON DELETE RESTRICT,
  CHECK (parent_id <> child_id),
  PRIMARY KEY (parent_id, child_id)
);
CREATE INDEX forgia_team_link_child ON forgia_team_link (child_id, parent_id);
CREATE TABLE forgia_team_capability (id text PRIMARY KEY);
INSERT INTO forgia_team_capability (id) VALUES
  ('team.update'), ('team.members.manage'), ('team.links.manage'),
  ('team.delete'), ('team.restore'), ('team.purge');
CREATE TABLE forgia_team_person_capability (
  team_id uuid NOT NULL REFERENCES forgia_team(id) ON DELETE CASCADE,
  person_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  capability_id text NOT NULL REFERENCES forgia_team_capability(id),
  PRIMARY KEY (team_id, person_id, capability_id)
);
CREATE INDEX forgia_team_person_access ON forgia_team_person_capability (person_id, team_id);
