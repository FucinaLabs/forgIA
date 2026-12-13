-- Operational defaults for protected appointments and project participation.
-- The appointment itself remains controlled by the existing administrative checks.
CREATE TABLE forgia_system_role (
  id text PRIMARY KEY CHECK (id IN ('system-installation-admin','system-company-admin','system-project-admin','system-participant')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0)
);
INSERT INTO forgia_system_role(id) VALUES
  ('system-installation-admin'),('system-company-admin'),('system-project-admin'),('system-participant');

CREATE TABLE forgia_system_role_capability (
  role_id text NOT NULL REFERENCES forgia_system_role(id),
  capability_id text NOT NULL REFERENCES forgia_global_capability(id),
  PRIMARY KEY(role_id,capability_id)
);
INSERT INTO forgia_system_role_capability(role_id,capability_id)
SELECT role_id,id FROM forgia_global_capability
CROSS JOIN (VALUES ('system-installation-admin'),('system-company-admin')) AS admins(role_id);
INSERT INTO forgia_system_role_capability(role_id,capability_id)
SELECT 'system-project-admin',id FROM forgia_project_capability;

CREATE OR REPLACE FUNCTION forgia_client_has_capability(client uuid, person text, capability text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM "user" u WHERE u.id=person
    AND NOT EXISTS (SELECT 1 FROM forgia_client_person_capability cp
      WHERE cp.client_id=client AND cp.person_id=person AND cp.capability_id=capability AND cp.effect='deny')
    AND (
      EXISTS (SELECT 1 FROM forgia_system_role_capability sc
        WHERE sc.role_id=CASE WHEN EXISTS (SELECT 1 FROM public."user" root WHERE root.id=u.id AND root."isAdmin") THEN 'system-installation-admin'
          WHEN u."isAdmin" THEN 'system-company-admin' ELSE '' END AND sc.capability_id=capability)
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

UPDATE forgia_client SET access_revision=access_revision+1;
UPDATE forgia_project SET access_revision=access_revision+1;
UPDATE forgia_global_access_state SET revision=revision+1;
