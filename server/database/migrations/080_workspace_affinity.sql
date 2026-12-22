-- Organization scope. Keep the physical owner across follow-ups, retries and retirement.
ALTER TABLE forgia_implementation ADD COLUMN workspace_runner_id uuid;
UPDATE forgia_implementation SET workspace_runner_id='00000000-0000-4000-8000-000000000016' WHERE workspace_status <> 'cleaned';
ALTER TABLE forgia_preparation_cleanup ADD COLUMN runner_id uuid;
ALTER TABLE forgia_implementation_cleanup ADD COLUMN runner_id uuid;

CREATE OR REPLACE FUNCTION forgia_queue_implementation_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO forgia_implementation_cleanup (
    implementation_id, project_id, runner_id, clean_workspace, clean_session, clean_artifacts,
    requested_at, next_attempt_at
  ) VALUES (OLD.id, OLD.project_id, OLD.workspace_runner_id, true, true, true, now(), now())
  ON CONFLICT (implementation_id) DO UPDATE SET
    runner_id = EXCLUDED.runner_id, clean_workspace = true, clean_session = true,
    clean_artifacts = true, next_attempt_at = now();
  RETURN OLD;
END;
$$;
