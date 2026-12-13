CREATE TABLE forgia_client_photo (
  client_id uuid PRIMARY KEY REFERENCES forgia_client(id) ON DELETE CASCADE,
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 2097152)
);
