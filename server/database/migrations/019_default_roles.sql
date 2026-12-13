-- Company scope. Add the agreed project roles without changing any existing assignment or default.
WITH inserted AS (
  INSERT INTO forgia_project_profile (id, name, revision, custom_name)
  SELECT seed.id, seed.name, 1, false
  FROM (VALUES
    ('project-manager', 'Project manager'),
    ('tech-lead', 'Tech Lead'),
    ('developer', 'Developer'),
    ('qa-tester', 'QA / Tester')
  ) AS seed(id, name)
  WHERE NOT EXISTS (
    SELECT 1 FROM forgia_project_profile p
    WHERE p.id=seed.id OR lower(btrim(p.name))=lower(seed.name)
  )
  RETURNING id
)
INSERT INTO forgia_project_profile_capability (profile_id, capability_id)
SELECT seed.profile_id, seed.capability_id
FROM (VALUES
  ('project-manager', 'project.update'),
  ('project-manager', 'project.participants.manage'),
  ('tech-lead', 'project.update'),
  ('tech-lead', 'project.repositories.manage'),
  ('tech-lead', 'project.ticketing.manage')
) AS seed(profile_id, capability_id)
JOIN inserted ON inserted.id=seed.profile_id;

-- Developer and QA currently add no management capabilities. Actual access still requires participation.
-- Administrative appointments and the implicit Participant are not ordinary assignable profiles.
