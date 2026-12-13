INSERT INTO forgia_project_capability(id) VALUES('project.repositories.manage');
INSERT INTO forgia_project_profile(id,name) VALUES('repositories','Gestione repository');
INSERT INTO forgia_project_profile_capability(profile_id,capability_id) VALUES('repositories','project.repositories.manage');
CREATE TABLE forgia_repository (
  id uuid PRIMARY KEY REFERENCES public.forgia_repository_key(id) ON DELETE RESTRICT,
  project_id uuid NOT NULL REFERENCES forgia_project(id) ON DELETE CASCADE,
  name text NOT NULL CHECK(char_length(name) BETWEEN 1 AND 160),
  url_encrypted bytea NOT NULL,
  visibility text NOT NULL CHECK(visibility IN ('public','private')),
  username text NOT NULL DEFAULT '',
  token_encrypted bytea,
  reference_branch text,
  revision integer NOT NULL DEFAULT 0,
  checked_at timestamptz NOT NULL DEFAULT now(),
  head_oid text
);
CREATE INDEX forgia_repository_project ON forgia_repository(project_id,id);
CREATE TABLE forgia_repository_activity (
  repository_id uuid PRIMARY KEY REFERENCES forgia_repository(id) ON DELETE CASCADE,
  lease_id uuid NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE FUNCTION forgia_repository_unregister() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN DELETE FROM public.forgia_repository_key WHERE id=OLD.id; RETURN OLD; END;
$$;
CREATE TRIGGER forgia_repository_unregister AFTER DELETE ON forgia_repository
FOR EACH ROW EXECUTE FUNCTION forgia_repository_unregister();
