CREATE TABLE forgia_repository_key (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES forgia_company(id) ON DELETE CASCADE,
  identity_hash text NOT NULL UNIQUE
);
