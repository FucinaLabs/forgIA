CREATE TABLE forgia_ai_exclusions (
  id integer PRIMARY KEY CHECK (id = 1),
  rules jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(rules) = 'array'),
  revision integer NOT NULL DEFAULT 0
);
INSERT INTO forgia_ai_exclusions(id) VALUES (1);
ALTER TABLE forgia_repository
  ADD COLUMN ai_exclusions jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(ai_exclusions) = 'array'),
  ADD COLUMN ai_exclusion_revision integer NOT NULL DEFAULT 0;
ALTER TABLE forgia_interview ADD COLUMN ai_exclusion_policy jsonb;
UPDATE forgia_interview i SET ai_exclusion_policy = jsonb_build_object(
  'version', 1,
  'capturedAt', NULL,
  'repositories', COALESCE((SELECT jsonb_agg(jsonb_build_object('id',r.id,'rules','[]'::jsonb) ORDER BY r.id)
    FROM forgia_repository r WHERE r.project_id=i.project_id), '[]'::jsonb)
);
ALTER TABLE forgia_interview ALTER COLUMN ai_exclusion_policy SET NOT NULL;
