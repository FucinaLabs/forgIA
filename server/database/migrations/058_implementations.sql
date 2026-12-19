-- Organization-scoped tables for the hierarchical multi-agent implementation module (ADR-0011).
-- All diff/log artifacts are stored encrypted on FORGIA_FILES_DIR (never in PostgreSQL).

CREATE TABLE forgia_implementation_project_settings (
  project_id uuid PRIMARY KEY REFERENCES forgia_project(id) ON DELETE CASCADE,
  timeout_ms integer CHECK (timeout_ms IS NULL OR (timeout_ms BETWEEN 60000 AND 28800000)),
  max_review_cycles integer CHECK (max_review_cycles IS NULL OR (max_review_cycles BETWEEN 1 AND 20)),
  workspace_retention_days integer CHECK (workspace_retention_days IS NULL OR (workspace_retention_days BETWEEN 1 AND 365)),
  artifact_retention_pushed_days integer CHECK (artifact_retention_pushed_days IS NULL OR (artifact_retention_pushed_days BETWEEN 30 AND 3650)),
  artifact_retention_unpushed_days integer CHECK (artifact_retention_unpushed_days IS NULL OR (artifact_retention_unpushed_days BETWEEN 30 AND 3650)),
  revision integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE forgia_implementation (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES forgia_project(id) ON DELETE CASCADE,
  owner_id text NOT NULL REFERENCES public."user"(id) ON DELETE CASCADE,
  connection_id uuid REFERENCES forgia_ticketing_connection(id) ON DELETE SET NULL,
  connection_revision integer NOT NULL,
  system_revision integer NOT NULL,
  external_ticket_id text NOT NULL CHECK (length(external_ticket_id) BETWEEN 1 AND 120),
  ticket_snapshot jsonb NOT NULL,
  branch_name text NOT NULL CHECK (length(branch_name) BETWEEN 1 AND 120),
  state text NOT NULL DEFAULT 'queued' CHECK (
    state IN (
      'queued',
      'running',
      'paused',
      'ready_for_review',
      'pushing',
      'pushed',
      'uncertain',
      'failed',
      'cancelled'
    )
  ),
  revision integer NOT NULL DEFAULT 0,
  current_phase text NOT NULL DEFAULT 'supervisor' CHECK (
    current_phase IN (
      'supervisor',
      'planner',
      'coder',
      'reviewer',
      'awaiting_user',
      'push',
      'done'
    )
  ),
  cycle_count integer NOT NULL DEFAULT 0 CHECK (cycle_count >= 0),
  max_review_cycles integer NOT NULL CHECK (max_review_cycles BETWEEN 1 AND 20),
  timeout_ms integer NOT NULL CHECK (timeout_ms BETWEEN 60000 AND 28800000),
  workspace_retention_days integer NOT NULL DEFAULT 7 CHECK (workspace_retention_days BETWEEN 1 AND 365),
  artifact_retention_pushed_days integer NOT NULL DEFAULT 30 CHECK (artifact_retention_pushed_days BETWEEN 30 AND 3650),
  artifact_retention_unpushed_days integer NOT NULL DEFAULT 60 CHECK (artifact_retention_unpushed_days BETWEEN 30 AND 3650),
  default_provider text NOT NULL CHECK (
    default_provider IN (
      'openai-codex',
      'anthropic',
      'github-copilot',
      'openai',
      'google',
      'opencode',
      'openai-compatible'
    )
  ),
  default_model text NOT NULL CHECK (length(default_model) BETWEEN 1 AND 200),
  role_models jsonb NOT NULL DEFAULT '{}'::jsonb,
  ai_exclusion_policy jsonb NOT NULL,
  use_project_knowledge boolean NOT NULL DEFAULT true,
  use_organization_knowledge boolean NOT NULL DEFAULT true,
  latest_plan text,
  latest_review jsonb,
  latest_summary text,
  usage jsonb,
  pending_push jsonb,
  last_error_code text,
  runtime_session_epoch integer NOT NULL DEFAULT 0 CHECK (runtime_session_epoch >= 0),
  workspace_status text NOT NULL DEFAULT 'active' CHECK (
    workspace_status IN ('active', 'pending_cleanup', 'cleaned')
  ),
  workspace_expire_at timestamptz,
  artifacts_expire_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX forgia_implementation_project_updated_idx
  ON forgia_implementation (project_id, updated_at DESC);

CREATE INDEX forgia_implementation_owner_project_idx
  ON forgia_implementation (owner_id, project_id, updated_at DESC);

CREATE INDEX forgia_implementation_ticket_idx
  ON forgia_implementation (project_id, connection_id, external_ticket_id);

CREATE INDEX forgia_implementation_workspace_cleanup_idx
  ON forgia_implementation (workspace_status, workspace_expire_at)
  WHERE workspace_status IN ('active', 'pending_cleanup');

CREATE INDEX forgia_implementation_artifacts_expire_idx
  ON forgia_implementation (artifacts_expire_at)
  WHERE artifacts_expire_at IS NOT NULL;

CREATE TABLE forgia_implementation_repo (
  id uuid PRIMARY KEY,
  implementation_id uuid NOT NULL REFERENCES forgia_implementation(id) ON DELETE CASCADE,
  repository_id uuid REFERENCES forgia_repository(id) ON DELETE SET NULL,
  repository_name text NOT NULL CHECK (length(repository_name) BETWEEN 1 AND 160),
  repository_revision integer NOT NULL,
  base_branch text NOT NULL CHECK (length(base_branch) BETWEEN 1 AND 255),
  base_commit text NOT NULL CHECK (base_commit ~ '^[a-f0-9]{40,64}$'),
  head_commit text CHECK (head_commit IS NULL OR head_commit ~ '^[a-f0-9]{40,64}$'),
  push_state text NOT NULL DEFAULT 'pending' CHECK (
    push_state IN ('pending', 'pushing', 'pushed', 'uncertain', 'failed', 'skipped')
  ),
  pushed_branch text CHECK (pushed_branch IS NULL OR length(pushed_branch) BETWEEN 1 AND 120),
  pushed_commit text CHECK (pushed_commit IS NULL OR pushed_commit ~ '^[a-f0-9]{40,64}$'),
  pushed_at timestamptz,
  diff_stats jsonb,
  has_diff_artifact boolean NOT NULL DEFAULT false,
  last_error_code text,
  UNIQUE (implementation_id, repository_id)
);

CREATE INDEX forgia_implementation_repo_impl_idx
  ON forgia_implementation_repo (implementation_id);

CREATE TABLE forgia_implementation_message (
  id uuid PRIMARY KEY,
  implementation_id uuid NOT NULL REFERENCES forgia_implementation(id) ON DELETE CASCADE,
  seq integer NOT NULL CHECK (seq >= 1),
  role text NOT NULL CHECK (role IN ('user', 'supervisor', 'planner', 'coder', 'reviewer', 'system')),
  cycle integer NOT NULL DEFAULT 0 CHECK (cycle >= 0),
  kind text NOT NULL CHECK (
    kind IN (
      'brief',
      'followup',
      'plan',
      'task',
      'implementation',
      'review',
      'correction_request',
      'summary',
      'error',
      'status'
    )
  ),
  content text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (implementation_id, seq)
);

CREATE INDEX forgia_implementation_message_impl_seq_idx
  ON forgia_implementation_message (implementation_id, seq ASC);

CREATE TABLE forgia_implementation_checkpoint (
  id uuid PRIMARY KEY,
  implementation_id uuid NOT NULL REFERENCES forgia_implementation(id) ON DELETE CASCADE,
  job_id uuid NOT NULL,
  seq integer NOT NULL CHECK (seq >= 1),
  cycle integer NOT NULL DEFAULT 0 CHECK (cycle >= 0),
  phase text NOT NULL CHECK (
    phase IN ('prepare', 'supervisor', 'planner', 'coder', 'reviewer', 'verify', 'snapshot')
  ),
  status text NOT NULL CHECK (status IN ('started', 'completed', 'failed', 'aborted')),
  summary text NOT NULL DEFAULT '',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (implementation_id, seq)
);

CREATE INDEX forgia_implementation_checkpoint_impl_seq_idx
  ON forgia_implementation_checkpoint (implementation_id, seq ASC);

CREATE TABLE forgia_implementation_cleanup (
  implementation_id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  clean_workspace boolean NOT NULL DEFAULT false,
  clean_session boolean NOT NULL DEFAULT false,
  clean_artifacts boolean NOT NULL DEFAULT false,
  requested_at timestamptz NOT NULL DEFAULT now(),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  last_error text
);

CREATE INDEX forgia_implementation_cleanup_due_idx
  ON forgia_implementation_cleanup (next_attempt_at ASC);

CREATE FUNCTION forgia_queue_implementation_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO forgia_implementation_cleanup (
    implementation_id,
    project_id,
    clean_workspace,
    clean_session,
    clean_artifacts,
    requested_at,
    next_attempt_at
  ) VALUES (
    OLD.id,
    OLD.project_id,
    true,
    true,
    true,
    now(),
    now()
  )
  ON CONFLICT (implementation_id) DO UPDATE SET
    clean_workspace = true,
    clean_session = true,
    clean_artifacts = true,
    next_attempt_at = now();
  RETURN OLD;
END;
$$;

CREATE TRIGGER forgia_implementation_cleanup_on_delete
  AFTER DELETE ON forgia_implementation
  FOR EACH ROW
  EXECUTE FUNCTION forgia_queue_implementation_cleanup();
