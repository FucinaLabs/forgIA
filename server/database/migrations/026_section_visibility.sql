-- Company scope. Remove ordinary role assignments and definitions while retaining
-- protected administrator appointments and direct project participation.
DELETE FROM forgia_global_person_profile;
DELETE FROM forgia_project_person_profile;
DELETE FROM forgia_global_profile_capability;
DELETE FROM forgia_project_profile_capability;
DELETE FROM forgia_global_profile;
DELETE FROM forgia_project_profile;
DELETE FROM forgia_system_role_capability WHERE role_id='system-participant';

INSERT INTO forgia_global_capability(id) VALUES
  ('clients.view'), ('projects.view'), ('integrations.view');

INSERT INTO forgia_system_role_capability(role_id,capability_id)
SELECT role_id, capability_id
FROM (VALUES ('system-installation-admin'), ('system-company-admin')) AS admins(role_id)
CROSS JOIN (VALUES ('clients.view'), ('projects.view'), ('integrations.view')) AS sections(capability_id);
INSERT INTO forgia_system_role_capability(role_id,capability_id)
VALUES ('system-project-admin', 'projects.view');

UPDATE forgia_global_access_state SET revision=revision+1;
UPDATE forgia_client SET access_revision=access_revision+1;
UPDATE forgia_project SET access_revision=access_revision+1;
