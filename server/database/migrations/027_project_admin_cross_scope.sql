-- Company scope: project administrators may receive company and client capabilities.
CREATE OR REPLACE FUNCTION forgia_client_has_capability(client uuid, person text, capability text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM "user" u WHERE u.id=person
    AND NOT EXISTS (SELECT 1 FROM forgia_client_person_capability cp
      WHERE cp.client_id=client AND cp.person_id=person AND cp.capability_id=capability AND cp.effect='deny')
    AND (
      EXISTS (SELECT 1 FROM forgia_system_role_capability sc
        WHERE sc.role_id=CASE WHEN EXISTS (SELECT 1 FROM public."user" root WHERE root.id=u.id AND root."isAdmin") THEN 'system-installation-admin'
          WHEN u."isAdmin" THEN 'system-company-admin' ELSE '' END AND sc.capability_id=capability)
      OR EXISTS (SELECT 1 FROM forgia_system_role_capability sc
        WHERE sc.role_id='system-project-admin' AND sc.capability_id=capability
        AND EXISTS (SELECT 1 FROM forgia_project_person pp
          JOIN forgia_project_participation p ON p.project_id=pp.project_id AND p.person_id=pp.person_id
          WHERE pp.person_id=person AND pp.is_project_admin))
      OR EXISTS (SELECT 1 FROM forgia_client_person_capability cp
        WHERE cp.client_id=client AND cp.person_id=person AND cp.capability_id=capability AND cp.effect='allow')
      OR EXISTS (SELECT 1 FROM forgia_global_person_profile pp
        JOIN forgia_global_profile_capability pc ON pc.profile_id=pp.profile_id
        WHERE pp.person_id=person AND pc.capability_id=capability)
    ));
$$;

