-- Participation is now always explicit. Existing team-only access is revoked.
UPDATE forgia_project SET revision=revision+1, access_revision=access_revision+1
WHERE id IN (SELECT project_id FROM forgia_project_team);
CREATE OR REPLACE VIEW forgia_project_participation AS
  SELECT p.project_id,p.person_id FROM forgia_project_person p WHERE p.direct
  AND NOT EXISTS(SELECT 1 FROM forgia_project_exclusion e WHERE e.project_id=p.project_id AND e.person_id=p.person_id);
DELETE FROM forgia_project_person_capability pc WHERE NOT EXISTS
  (SELECT 1 FROM forgia_project_participation pp WHERE pp.project_id=pc.project_id AND pp.person_id=pc.person_id);
DELETE FROM forgia_project_person_profile pc WHERE NOT EXISTS
  (SELECT 1 FROM forgia_project_participation pp WHERE pp.project_id=pc.project_id AND pp.person_id=pc.person_id);
DELETE FROM forgia_project_person WHERE NOT direct;
DROP TABLE forgia_project_team;
DROP TABLE forgia_team_person_capability;
DROP TABLE forgia_team_capability;
DROP TABLE forgia_team_member;
DROP TABLE forgia_team_link;
DROP TABLE forgia_team;
UPDATE forgia_global_access_state SET revision=revision+1;
UPDATE forgia_global_profile SET revision=revision+1 WHERE id IN
  (SELECT profile_id FROM forgia_global_profile_capability WHERE capability_id='teams.create');
DELETE FROM forgia_global_person_capability WHERE capability_id='teams.create';
DELETE FROM forgia_global_profile_capability WHERE capability_id='teams.create';
DELETE FROM forgia_global_capability WHERE id='teams.create';
DELETE FROM forgia_global_person_profile WHERE profile_id='teams'
  AND NOT EXISTS (SELECT 1 FROM forgia_global_profile_capability WHERE profile_id='teams');
DELETE FROM forgia_global_profile WHERE id='teams'
  AND NOT EXISTS (SELECT 1 FROM forgia_global_profile_capability WHERE profile_id='teams');
-- A customized legacy profile may contain unrelated rights: retain those.
UPDATE forgia_global_profile SET name='Profilo personalizzato' WHERE id='teams';
