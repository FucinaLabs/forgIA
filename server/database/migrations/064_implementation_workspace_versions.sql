-- Organization scope. NULL keeps legacy paths until the next accepted update.
ALTER TABLE forgia_implementation_repo
  ADD COLUMN workspace_generation uuid,
  ADD COLUMN diff_artifact_id uuid;
