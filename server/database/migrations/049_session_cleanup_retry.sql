ALTER TABLE forgia_interview_session_cleanup
  ADD COLUMN next_attempt_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX forgia_interview_session_cleanup_pending
  ON forgia_interview_session_cleanup(next_attempt_at,created_at);

CREATE OR REPLACE FUNCTION forgia_queue_interview_session_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('INSERT INTO %I.forgia_interview_session_cleanup(interview_id) VALUES ($1) ON CONFLICT DO NOTHING', TG_TABLE_SCHEMA) USING OLD.id;
  RETURN OLD;
END;
$$;

CREATE FUNCTION forgia_queue_published_session_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state = 'published' AND OLD.state IS DISTINCT FROM NEW.state THEN
    EXECUTE format('INSERT INTO %I.forgia_interview_session_cleanup(interview_id) VALUES ($1) ON CONFLICT DO NOTHING', TG_TABLE_SCHEMA) USING NEW.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER forgia_interview_session_cleanup_on_publish
AFTER UPDATE OF state ON forgia_interview FOR EACH ROW
EXECUTE FUNCTION forgia_queue_published_session_cleanup();

INSERT INTO forgia_interview_session_cleanup(interview_id)
SELECT id FROM forgia_interview WHERE state='published'
ON CONFLICT DO NOTHING;
