CREATE TABLE forgia_project (
  id uuid PRIMARY KEY,
  client_id uuid NOT NULL REFERENCES forgia_client(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 160 AND name = btrim(name)),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 4000),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  access_revision integer NOT NULL DEFAULT 0 CHECK (access_revision >= 0),
  archived_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX forgia_project_unique_name ON forgia_project (client_id, lower(btrim(name)));
CREATE TABLE forgia_project_person (
  project_id uuid NOT NULL REFERENCES forgia_project(id) ON DELETE CASCADE,
  person_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  direct boolean NOT NULL DEFAULT true,
  is_project_admin boolean NOT NULL DEFAULT false,
  PRIMARY KEY (project_id, person_id)
);
CREATE TABLE forgia_project_team (
  project_id uuid NOT NULL REFERENCES forgia_project(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES forgia_team(id) ON DELETE RESTRICT,
  PRIMARY KEY (project_id, team_id)
);
CREATE INDEX forgia_project_team_reverse ON forgia_project_team(team_id, project_id);
CREATE TABLE forgia_project_exclusion (
  project_id uuid NOT NULL REFERENCES forgia_project(id) ON DELETE CASCADE,
  person_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  PRIMARY KEY (project_id, person_id)
);
CREATE TABLE forgia_project_capability (id text PRIMARY KEY);
INSERT INTO forgia_project_capability(id) VALUES ('project.update'), ('project.participants.manage'), ('project.permissions.manage'),
  ('project.archive'), ('project.reactivate'), ('project.delete'), ('project.restore'), ('project.purge'), ('project.transfer');
CREATE TABLE forgia_project_person_capability (
  project_id uuid NOT NULL REFERENCES forgia_project(id) ON DELETE CASCADE,
  person_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  capability_id text NOT NULL REFERENCES forgia_project_capability(id),
  effect text NOT NULL CHECK (effect IN ('allow', 'deny')),
  PRIMARY KEY (project_id, person_id, capability_id)
);
CREATE TABLE forgia_project_profile (id text PRIMARY KEY, name text NOT NULL, revision integer NOT NULL DEFAULT 0);
CREATE TABLE forgia_project_profile_capability (
  profile_id text NOT NULL REFERENCES forgia_project_profile(id) ON DELETE CASCADE,
  capability_id text NOT NULL REFERENCES forgia_project_capability(id),
  PRIMARY KEY (profile_id, capability_id)
);
INSERT INTO forgia_project_profile(id, name) VALUES ('editor', 'Modifica dati'), ('coordination', 'Gestione partecipanti');
INSERT INTO forgia_project_profile_capability(profile_id, capability_id) VALUES
  ('editor', 'project.update'), ('coordination', 'project.update'), ('coordination', 'project.participants.manage');
CREATE TABLE forgia_project_person_profile (
  project_id uuid NOT NULL REFERENCES forgia_project(id) ON DELETE CASCADE,
  person_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  profile_id text NOT NULL REFERENCES forgia_project_profile(id),
  PRIMARY KEY (project_id, person_id, profile_id)
);
CREATE VIEW forgia_project_participation AS
  WITH RECURSIVE included_teams(project_id, team_id) AS (
    SELECT pt.project_id, pt.team_id FROM forgia_project_team pt JOIN forgia_team t ON t.id = pt.team_id WHERE t.deleted_at IS NULL
    UNION
    SELECT it.project_id, l.child_id FROM included_teams it JOIN forgia_team_link l ON l.parent_id = it.team_id
      JOIN forgia_team t ON t.id = l.child_id WHERE t.deleted_at IS NULL
  ), people(project_id, person_id) AS (
    SELECT project_id, person_id FROM forgia_project_person WHERE direct
    UNION
    SELECT it.project_id, m.person_id FROM included_teams it JOIN forgia_team_member m ON m.team_id = it.team_id
  ) SELECT p.project_id, p.person_id FROM people p WHERE NOT EXISTS (
    SELECT 1 FROM forgia_project_exclusion e WHERE e.project_id = p.project_id AND e.person_id = p.person_id
  );
CREATE FUNCTION forgia_project_has_capability(project uuid, person text, capability text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM "user" u WHERE u.id = person AND (
    u."isAdmin" OR (
      EXISTS (SELECT 1 FROM forgia_project_participation WHERE project_id = project AND person_id = person)
      AND NOT EXISTS (SELECT 1 FROM forgia_project_person_capability WHERE project_id = project AND person_id = person AND capability_id = capability AND effect = 'deny')
      AND (
        EXISTS (SELECT 1 FROM forgia_project_person WHERE project_id = project AND person_id = person AND is_project_admin)
        OR EXISTS (SELECT 1 FROM forgia_project_person_capability WHERE project_id = project AND person_id = person AND capability_id = capability AND effect = 'allow')
        OR EXISTS (SELECT 1 FROM forgia_project_person_profile pp JOIN forgia_project_profile_capability pc ON pc.profile_id = pp.profile_id
          WHERE pp.project_id = project AND pp.person_id = person AND pc.capability_id = capability)
      )
    )
  ));
$$;
