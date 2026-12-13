-- Company roles may carry capabilities for all three resource scopes.
INSERT INTO forgia_global_capability(id)
SELECT id FROM forgia_client_capability ON CONFLICT DO NOTHING;
INSERT INTO forgia_global_capability(id)
SELECT id FROM forgia_project_capability ON CONFLICT DO NOTHING;

ALTER TABLE forgia_client_person_capability
  ADD COLUMN effect text NOT NULL DEFAULT 'allow' CHECK (effect IN ('allow', 'deny'));

CREATE FUNCTION forgia_client_has_capability(client uuid, person text, capability text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM "user" u WHERE u.id = person AND (
    u."isAdmin" OR (
      NOT EXISTS (SELECT 1 FROM forgia_client_person_capability cp
        WHERE cp.client_id=client AND cp.person_id=person AND cp.capability_id=capability AND cp.effect='deny')
      AND (
        EXISTS (SELECT 1 FROM forgia_client_person_capability cp
          WHERE cp.client_id=client AND cp.person_id=person AND cp.capability_id=capability AND cp.effect='allow')
        OR EXISTS (SELECT 1 FROM forgia_global_person_profile pp
          JOIN forgia_global_profile_capability pc ON pc.profile_id=pp.profile_id
          WHERE pp.person_id=person AND pc.capability_id=capability)
      )
    )
  ));
$$;

CREATE OR REPLACE FUNCTION forgia_project_has_capability(project uuid, person text, capability text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM "user" u WHERE u.id = person AND (
    u."isAdmin" OR (
      EXISTS (SELECT 1 FROM forgia_project_participation WHERE project_id=project AND person_id=person)
      AND NOT EXISTS (SELECT 1 FROM forgia_project_person_capability
        WHERE project_id=project AND person_id=person AND capability_id=capability AND effect='deny')
      AND (
        EXISTS (SELECT 1 FROM forgia_project_person WHERE project_id=project AND person_id=person AND is_project_admin)
        OR EXISTS (SELECT 1 FROM forgia_project_person_capability
          WHERE project_id=project AND person_id=person AND capability_id=capability AND effect='allow')
        OR EXISTS (SELECT 1 FROM forgia_project_person_profile pp
          JOIN forgia_project_profile_capability pc ON pc.profile_id=pp.profile_id
          WHERE pp.project_id=project AND pp.person_id=person AND pc.capability_id=capability)
        OR EXISTS (SELECT 1 FROM forgia_global_person_profile pp
          JOIN forgia_global_profile_capability pc ON pc.profile_id=pp.profile_id
          WHERE pp.person_id=person AND pc.capability_id=capability)
      )
    )
  ));
$$;
