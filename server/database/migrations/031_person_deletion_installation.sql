ALTER TABLE public.forgia_installation_audit DROP CONSTRAINT forgia_installation_audit_actor_id_fkey;
ALTER TABLE public.forgia_installation_audit ADD CONSTRAINT forgia_installation_audit_actor_id_fkey FOREIGN KEY(actor_id) REFERENCES public."user"(id) ON DELETE SET NULL;
ALTER TABLE public.forgia_impersonation_action ALTER COLUMN actor_id DROP NOT NULL;
ALTER TABLE public.forgia_impersonation_action ALTER COLUMN target_id DROP NOT NULL;
ALTER TABLE public.forgia_impersonation_action DROP CONSTRAINT forgia_impersonation_action_actor_id_fkey;
ALTER TABLE public.forgia_impersonation_action DROP CONSTRAINT forgia_impersonation_action_target_id_fkey;
ALTER TABLE public.forgia_impersonation_action ADD CONSTRAINT forgia_impersonation_action_actor_id_fkey FOREIGN KEY(actor_id) REFERENCES public."user"(id) ON DELETE SET NULL;
ALTER TABLE public.forgia_impersonation_action ADD CONSTRAINT forgia_impersonation_action_target_id_fkey FOREIGN KEY(target_id) REFERENCES public."user"(id) ON DELETE SET NULL;
