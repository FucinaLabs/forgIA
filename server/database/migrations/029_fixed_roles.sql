-- Company scope: replace configurable grants with fixed scoped appointments.
-- Historical capability tables remain for migration/audit compatibility only.
CREATE TABLE forgia_client_manager (
  client_id uuid NOT NULL REFERENCES forgia_client(id) ON DELETE CASCADE,
  person_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  PRIMARY KEY (client_id, person_id)
);
CREATE INDEX forgia_client_manager_person ON forgia_client_manager(person_id, client_id);

INSERT INTO forgia_client_manager(client_id,person_id)
SELECT client_id,person_id FROM forgia_client_person_capability
GROUP BY client_id,person_id
HAVING count(*) FILTER (WHERE effect='allow')=(SELECT count(*) FROM forgia_client_capability)
  AND count(*) FILTER (WHERE effect='deny')=0;

-- Explicit user decision: people with residual granular personal grants become
-- installation administrators. Exclude synthetic role-preview identities.
WITH residual AS (
  SELECT person_id FROM forgia_global_person_capability
  UNION SELECT person_id FROM forgia_project_person_capability
  UNION SELECT person_id FROM forgia_global_person_profile
  UNION SELECT person_id FROM forgia_project_person_profile
  UNION SELECT person_id FROM forgia_client_person_capability
    GROUP BY client_id,person_id
    HAVING count(*) FILTER (WHERE effect='allow')<>(SELECT count(*) FROM forgia_client_capability)
      OR count(*) FILTER (WHERE effect='deny')>0
), promoted AS (
  UPDATE public."user" SET "isAdmin"=true
  WHERE id IN (SELECT person_id FROM residual) AND id NOT LIKE 'preview:%' AND NOT "isAdmin"
  RETURNING id
)
INSERT INTO forgia_audit(actor_id,action,target_id,details)
SELECT NULL,'role.migration.installation_admin',id,'{"migration":"029_fixed_roles"}'::jsonb FROM promoted;

DELETE FROM forgia_global_person_capability;
DELETE FROM forgia_project_person_capability;
DELETE FROM forgia_client_person_capability;
DELETE FROM forgia_global_person_profile;
DELETE FROM forgia_project_person_profile;
DELETE FROM forgia_global_profile_capability;
DELETE FROM forgia_project_profile_capability;
DELETE FROM forgia_global_profile;
DELETE FROM forgia_project_profile;
DELETE FROM forgia_system_role_capability;

CREATE OR REPLACE FUNCTION forgia_client_has_capability(client uuid, person text, capability text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM "user" u WHERE u.id=person
    AND EXISTS (SELECT 1 FROM forgia_client c WHERE c.id=client)
    AND EXISTS (SELECT 1 FROM forgia_client_capability WHERE id=capability)
    AND (u."isAdmin" OR EXISTS (SELECT 1 FROM forgia_client_manager m WHERE m.client_id=client AND m.person_id=person)));
$$;

CREATE OR REPLACE FUNCTION forgia_project_has_capability(project uuid, person text, capability text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM "user" u JOIN forgia_project p ON p.id=project
    WHERE u.id=person AND EXISTS (SELECT 1 FROM forgia_project_capability WHERE id=capability)
    AND (u."isAdmin"
      OR EXISTS (SELECT 1 FROM forgia_client_manager m WHERE m.client_id=p.client_id AND m.person_id=person)
      OR EXISTS (SELECT 1 FROM forgia_project_person pp JOIN forgia_project_participation part
        ON part.project_id=pp.project_id AND part.person_id=pp.person_id
        WHERE pp.project_id=project AND pp.person_id=person AND pp.is_project_admin)));
$$;

CREATE FUNCTION forgia_project_can_read(project uuid, person text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS(SELECT 1 FROM "user" u JOIN forgia_project p ON p.id=project WHERE u.id=person AND (
    u."isAdmin" OR EXISTS(SELECT 1 FROM forgia_client_manager m WHERE m.client_id=p.client_id AND m.person_id=person)
    OR (EXISTS(SELECT 1 FROM forgia_project_participation part WHERE part.project_id=project AND part.person_id=person)
      AND (p.deleted_at IS NULL OR forgia_project_has_capability(project,person,'project.restore')))));
$$;

UPDATE forgia_global_access_state SET revision=revision+1;
UPDATE forgia_client SET access_revision=access_revision+1;
UPDATE forgia_project SET access_revision=access_revision+1,revision=revision+1;
