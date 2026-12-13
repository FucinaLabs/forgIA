ALTER TABLE forgia_repository ADD COLUMN synced_at timestamptz;
CREATE TABLE forgia_repository_snapshot (
  repository_id uuid PRIMARY KEY REFERENCES forgia_repository(id) ON DELETE CASCADE,
  content bytea NOT NULL CHECK(octet_length(content) <= 52428800)
);
