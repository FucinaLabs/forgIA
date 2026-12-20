-- Existing implementations already have accepted workspaces (legacy layout).
ALTER TABLE forgia_implementation
  DROP CONSTRAINT forgia_implementation_current_phase_check,
  ADD CONSTRAINT forgia_implementation_current_phase_check CHECK (
    current_phase IN ('prepare','supervisor','planner','coder','reviewer','awaiting_user','push','done')
  ),
  ADD COLUMN prepared_repositories integer NOT NULL DEFAULT 0 CHECK (prepared_repositories >= 0),
  ADD COLUMN preparation_ticket_stamp text,
  ADD COLUMN request_id uuid,
  ADD COLUMN request_digest text;

CREATE UNIQUE INDEX forgia_implementation_request_idx
  ON forgia_implementation(project_id,owner_id,request_id) WHERE request_id IS NOT NULL;

ALTER TABLE forgia_implementation_repo
  ALTER COLUMN base_commit DROP NOT NULL,
  ADD COLUMN workspace_resource uuid,
  ADD CONSTRAINT forgia_pending_clone_check CHECK (
    base_commit IS NOT NULL OR (head_commit IS NULL AND workspace_resource IS NULL
      AND workspace_generation IS NULL AND NOT has_diff_artifact AND push_state='pending')
  );

-- No cascading FK. A provisional resource must be reclaimed even after deletion.
-- Acceptance consumes this receipt in the same transaction as all pointers.
CREATE TABLE forgia_preparation_cleanup (
  resource_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  implementation_id uuid NOT NULL,
  job_id uuid NOT NULL,
  lease_token uuid NOT NULL,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(job_id,lease_token)
);
CREATE INDEX forgia_preparation_cleanup_due ON forgia_preparation_cleanup(next_attempt_at);
CREATE TRIGGER wake_cleanup AFTER INSERT OR UPDATE ON forgia_preparation_cleanup
  FOR EACH ROW EXECUTE FUNCTION public.forgia_wake_cleanup();
