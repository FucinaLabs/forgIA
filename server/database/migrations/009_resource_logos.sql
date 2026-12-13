CREATE TABLE forgia_project_photo (
  project_id uuid PRIMARY KEY REFERENCES forgia_project(id) ON DELETE CASCADE,
  content bytea NOT NULL CHECK (octet_length(content) <= 2097152)
);
CREATE TABLE forgia_company_photo (
  id integer PRIMARY KEY CHECK (id = 1),
  content bytea CHECK (octet_length(content) <= 2097152),
  revision integer NOT NULL DEFAULT 0
);
INSERT INTO forgia_company_photo(id) VALUES(1);
