-- Organization scope. Only an unchanged revision proves the historic source.
ALTER TABLE forgia_implementation_repo ADD COLUMN source_identity_hash text;

UPDATE forgia_implementation_repo link
SET source_identity_hash = k.identity_hash
FROM forgia_implementation i, forgia_repository r, public.forgia_repository_key k
WHERE link.implementation_id = i.id AND link.repository_id = r.id
  AND r.project_id = i.project_id AND k.id = r.id
  AND r.revision = link.repository_revision AND r.reference_branch = link.base_branch;

CREATE INDEX forgia_implementation_repo_source_idx
  ON forgia_implementation_repo(repository_id) WHERE source_identity_hash IS NOT NULL;
