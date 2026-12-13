-- Company scope: personal grants and denials for clients and projects.
CREATE OR REPLACE FUNCTION forgia_client_has_capability(client uuid, person text, capability text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM "user" u WHERE u.id=person
    AND NOT EXISTS (SELECT 1 FROM forgia_client_person_capability cp
      WHERE cp.client_id=client AND cp.person_id=person AND cp.capability_id=capability AND cp.effect='deny')
    AND NOT EXISTS (SELECT 1 FROM forgia_global_person_capability gc
      WHERE gc.person_id=person AND gc.capability_id=capability AND gc.effect='deny')
    AND (
      EXISTS (SELECT 1 FROM forgia_system_role_capability sc
        WHERE sc.role_id=CASE WHEN EXISTS (SELECT 1 FROM public."user" root WHERE root.id=u.id AND root."isAdmin") THEN 'system-installation-admin'
          WHEN u."isAdmin" THEN 'system-company-admin' ELSE '' END AND sc.capability_id=capability)
      OR EXISTS (SELECT 1 FROM forgia_system_role_capability sc
        WHERE sc.role_id='system-project-admin' AND sc.capability_id=capability
        AND EXISTS (SELECT 1 FROM forgia_project_person pp
          JOIN forgia_project_participation p ON p.project_id=pp.project_id AND p.person_id=pp.person_id
          WHERE pp.person_id=person AND pp.is_project_admin))
      OR EXISTS (SELECT 1 FROM forgia_global_person_capability gc
        WHERE gc.person_id=person AND gc.capability_id=capability AND gc.effect='allow')
      OR EXISTS (SELECT 1 FROM forgia_client_person_capability cp
        WHERE cp.client_id=client AND cp.person_id=person AND cp.capability_id=capability AND cp.effect='allow')
      OR EXISTS (SELECT 1 FROM forgia_global_person_profile pp
        JOIN forgia_global_profile_capability pc ON pc.profile_id=pp.profile_id
        WHERE pp.person_id=person AND pc.capability_id=capability)
    ));
$$;

CREATE OR REPLACE FUNCTION forgia_project_has_capability(project uuid, person text, capability text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM "user" u WHERE u.id=person
    AND NOT EXISTS (SELECT 1 FROM forgia_project_person_capability
      WHERE project_id=project AND person_id=person AND capability_id=capability AND effect='deny')
    AND NOT EXISTS (SELECT 1 FROM forgia_global_person_capability gc
      WHERE gc.person_id=person AND gc.capability_id=capability AND gc.effect='deny')
    AND (
      EXISTS (SELECT 1 FROM forgia_system_role_capability sc
        WHERE sc.role_id=CASE WHEN EXISTS (SELECT 1 FROM public."user" root WHERE root.id=u.id AND root."isAdmin") THEN 'system-installation-admin'
          WHEN u."isAdmin" THEN 'system-company-admin' ELSE '' END AND sc.capability_id=capability)
      OR (EXISTS (SELECT 1 FROM forgia_project_participation WHERE project_id=project AND person_id=person)
        AND (
          EXISTS (SELECT 1 FROM forgia_system_role_capability sc
            JOIN forgia_project_person pp ON pp.project_id=project AND pp.person_id=person AND pp.is_project_admin
            WHERE sc.role_id='system-project-admin' AND sc.capability_id=capability)
          OR EXISTS (SELECT 1 FROM forgia_system_role_capability sc
            WHERE sc.role_id='system-participant' AND sc.capability_id=capability)
          OR EXISTS (SELECT 1 FROM forgia_global_person_capability gc
            WHERE gc.person_id=person AND gc.capability_id=capability AND gc.effect='allow')
          OR EXISTS (SELECT 1 FROM forgia_project_person_capability
            WHERE project_id=project AND person_id=person AND capability_id=capability AND effect='allow')
          OR EXISTS (SELECT 1 FROM forgia_project_person_profile pp
            JOIN forgia_project_profile_capability pc ON pc.profile_id=pp.profile_id
            WHERE pp.project_id=project AND pp.person_id=person AND pc.capability_id=capability)
          OR EXISTS (SELECT 1 FROM forgia_global_person_profile pp
            JOIN forgia_global_profile_capability pc ON pc.profile_id=pp.profile_id
            WHERE pp.person_id=person AND pc.capability_id=capability)
        ))
    ));
$$;

