-- Preserve audit and invitation history when an account is deleted.
ALTER TABLE forgia_audit DROP CONSTRAINT forgia_audit_actor_id_fkey;
ALTER TABLE forgia_audit ADD CONSTRAINT forgia_audit_actor_id_fkey FOREIGN KEY(actor_id) REFERENCES public."user"(id) ON DELETE SET NULL;
ALTER TABLE forgia_invitation ALTER COLUMN invited_by DROP NOT NULL;
ALTER TABLE forgia_invitation DROP CONSTRAINT forgia_invitation_invited_by_fkey;
ALTER TABLE forgia_invitation ADD CONSTRAINT forgia_invitation_invited_by_fkey FOREIGN KEY(invited_by) REFERENCES public."user"(id) ON DELETE SET NULL;
