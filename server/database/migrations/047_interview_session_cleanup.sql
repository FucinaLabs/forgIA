CREATE TABLE forgia_interview_session_cleanup (
  interview_id uuid PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION forgia_queue_interview_session_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO forgia_interview_session_cleanup(interview_id) VALUES (OLD.id)
  ON CONFLICT DO NOTHING;
  RETURN OLD;
END;
$$;

CREATE TRIGGER forgia_interview_session_cleanup_on_delete
AFTER DELETE ON forgia_interview FOR EACH ROW
EXECUTE FUNCTION forgia_queue_interview_session_cleanup();
