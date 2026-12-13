CREATE TABLE forgia_interview_attachment (
  id uuid PRIMARY KEY,
  interview_id uuid NOT NULL REFERENCES forgia_interview(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('image', 'text', 'link')),
  name text NOT NULL CHECK(length(name) BETWEEN 1 AND 240),
  mime_type text NOT NULL CHECK(length(mime_type) BETWEEN 1 AND 120),
  size_bytes integer NOT NULL DEFAULT 0 CHECK(size_bytes >= 0 AND size_bytes <= 4194304),
  url text CHECK(url IS NULL OR length(url) BETWEEN 1 AND 2048),
  content bytea,
  text_content text CHECK(text_content IS NULL OR length(text_content) <= 262144),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX forgia_interview_attachment_interview
  ON forgia_interview_attachment(interview_id, created_at ASC);
