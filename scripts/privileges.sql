-- Installed by the owner after migrations. Only the migrator writes the blueprint.
CREATE TABLE IF NOT EXISTS forgia_private.blueprint (
  id boolean PRIMARY KEY CHECK(id), version text NOT NULL, scripts jsonb NOT NULL
);
CREATE OR REPLACE FUNCTION public.forgia_tenant_id() RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE WHEN session_user ~ '^forgia_org_[a-f0-9]{32}$'
    THEN substr(session_user,12)::uuid END
$$;
GRANT EXECUTE ON FUNCTION public.forgia_tenant_id TO forgia_tenant;

GRANT SELECT, INSERT, UPDATE, DELETE ON public."user", public.account, public.session,
 public."twoFactor", public."rateLimit", public.verification, public.forgia_organization_member,
 public.forgia_impersonation_preview, public.forgia_role_preview, public.forgia_impersonation_action,
 public.forgia_recovery_token, public.forgia_diagnostic, public.forgia_runtime_turn_metric,
 public.forgia_monitor_settings, public.forgia_rate_limit, public.forgia_installation_audit TO forgia_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO forgia_app;
GRANT SELECT ON public.forgia_release,public.forgia_serving_organization,public.forgia_organization TO forgia_app, forgia_scheduler;
GRANT SELECT,UPDATE ON public.forgia_periodic TO forgia_app,forgia_scheduler;
GRANT SELECT ON public.forgia_recovery_due TO forgia_scheduler;
GRANT SELECT ON public.forgia_interview_locator TO forgia_app;
GRANT SELECT ON public.forgia_housekeeping TO forgia_scheduler;
GRANT SELECT,INSERT,UPDATE ON public.forgia_housekeeping TO forgia_app;
GRANT SELECT,INSERT,UPDATE ON public.forgia_runner, public.forgia_runner_binding TO forgia_app;
GRANT SELECT ON public.forgia_runner,public.forgia_runner_binding,public.forgia_runner_exchange TO forgia_scheduler;
GRANT SELECT ON public.forgia_runner_binding TO forgia_tenant;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.forgia_runner_exchange,public.forgia_runner_event TO forgia_tenant;
GRANT SELECT,UPDATE,DELETE ON public.forgia_runner_exchange TO forgia_app;
GRANT SELECT, UPDATE ON public.forgia_implementation_job TO forgia_scheduler;
GRANT SELECT, UPDATE, DELETE ON public.forgia_implementation_step_cleanup TO forgia_scheduler;

GRANT SELECT ON public.forgia_organization_member TO forgia_tenant;
GRANT SELECT(id,name,email,"twoFactorEnabled","isAdmin") ON public."user" TO forgia_tenant;
-- FOR SHARE takes UPDATE privilege on one column. No write policy is granted.
GRANT UPDATE("updatedAt") ON public."user" TO forgia_tenant;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.forgia_repository_key TO forgia_tenant;
GRANT SELECT, INSERT, UPDATE ON public.forgia_implementation_job TO forgia_tenant;
GRANT INSERT ON public.forgia_implementation_step_cleanup TO forgia_tenant;
GRANT USAGE ON SEQUENCE public.forgia_runner_event_sequence_seq,public.forgia_implementation_step_identity TO forgia_tenant;

DO $$
DECLARE rel text;
BEGIN
  FOREACH rel IN ARRAY ARRAY['forgia_organization_member','forgia_repository_key','forgia_implementation_job','forgia_implementation_step_cleanup','forgia_runner_binding','forgia_runner_exchange','forgia_runner_event'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',rel);
    EXECUTE format('DROP POLICY IF EXISTS tenant_scope ON public.%I',rel);
    EXECUTE format('CREATE POLICY tenant_scope ON public.%I TO forgia_tenant USING (organization_id = public.forgia_tenant_id()) WITH CHECK (organization_id = public.forgia_tenant_id())',rel);
    EXECUTE format('DROP POLICY IF EXISTS control_scope ON public.%I',rel);
    EXECUTE format('CREATE POLICY control_scope ON public.%I TO forgia_app,forgia_scheduler USING (true)',rel);
  END LOOP;
END $$;
ALTER TABLE public."user" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS identity_management ON public."user";
CREATE POLICY identity_management ON public."user" TO forgia_app USING (true);
DROP POLICY IF EXISTS member_visibility ON public."user";
CREATE POLICY member_visibility ON public."user" FOR SELECT TO forgia_tenant
 USING ("isAdmin" OR EXISTS(SELECT 1 FROM public.forgia_organization_member m WHERE m.person_id=id AND m.organization_id=public.forgia_tenant_id()));
DROP POLICY IF EXISTS member_lock ON public."user";
CREATE POLICY member_lock ON public."user" FOR UPDATE TO forgia_tenant
 USING ("isAdmin" OR EXISTS(SELECT 1 FROM public.forgia_organization_member m WHERE m.person_id=id AND m.organization_id=public.forgia_tenant_id())) WITH CHECK(false);

CREATE OR REPLACE FUNCTION forgia_private.grant_tenant(tenant uuid, verifier text)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  login_name text := 'forgia_org_' || replace(tenant::text, '-', '');
  target text;
BEGIN
  SELECT schema_name INTO STRICT target FROM public.forgia_organization WHERE id=tenant;
  IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname=login_name) THEN
    PERFORM forgia_private.create_login(tenant,verifier);
  ELSIF NOT pg_has_role(login_name,'forgia_tenant','MEMBER') THEN
    RAISE EXCEPTION 'Invalid tenant login';
  END IF;
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I,forgia_app',target,login_name);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA %I TO %I',target,login_name);
  EXECUTE format('REVOKE ALL ON %I.forgia_migration,%I."user" FROM %I',target,target,login_name);
  EXECUTE format('GRANT SELECT ON %I."user" TO %I,forgia_app',target,login_name);
  EXECUTE format('GRANT USAGE ON ALL SEQUENCES IN SCHEMA %I TO %I',target,login_name);
  EXECUTE format('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA %I TO %I',target,login_name);
  EXECUTE format('REVOKE USAGE ON SCHEMA %I FROM forgia_scheduler',target);
  -- Installation administration and invite acceptance use a single transaction.
  PERFORM set_config('search_path',quote_ident(target),true);
  GRANT SELECT, INSERT, UPDATE, DELETE ON forgia_client_manager,forgia_client_person_capability,
    forgia_project_person_capability,forgia_project_person_profile,forgia_project_exclusion,
    forgia_project_person,forgia_global_person_capability,forgia_global_person_profile,
    forgia_global_access_state,forgia_invitation TO forgia_app;
  GRANT SELECT ON forgia_project_profile,forgia_global_profile,forgia_project_participation TO forgia_app;
  GRANT SELECT(id,deleted_at,access_revision),UPDATE(access_revision) ON forgia_client TO forgia_app;
  GRANT SELECT(id,deleted_at,access_revision,revision),UPDATE(access_revision,revision) ON forgia_project TO forgia_app;
  GRANT DELETE ON forgia_ticketing_credential,forgia_jira_oauth_login,forgia_user_favorite,forgia_ai_login,forgia_ai_connection TO forgia_app;
  GRANT SELECT(person_id) ON forgia_ticketing_credential TO forgia_app;
  GRANT SELECT(owner_id) ON forgia_jira_oauth_login,forgia_ai_login,forgia_ai_connection TO forgia_app;
  GRANT SELECT(user_id) ON forgia_user_favorite TO forgia_app;
  GRANT SELECT(created_by,updated_by), UPDATE(created_by,updated_by) ON forgia_project_knowledge,forgia_organization_knowledge TO forgia_app;
  GRANT SELECT(created_at), INSERT, DELETE ON forgia_audit TO forgia_app;
  GRANT USAGE ON SEQUENCE forgia_audit_id_seq TO forgia_app;
  IF target='organization_default' THEN GRANT SELECT(id), INSERT(id,name) ON forgia_instance TO forgia_app; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.forgia_provision(tenant uuid, title text, description_value text, verifier text, actor text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  target text := 'organization_' || replace(tenant::text,'-','');
  script jsonb;
  template forgia_private.blueprint%ROWTYPE;
BEGIN
  -- Serialize DDL that takes incompatible locks on shared identity references.
  PERFORM pg_advisory_xact_lock(50481501);
  PERFORM pg_advisory_xact_lock_shared(50481514);
  IF NOT EXISTS(SELECT FROM public."user" WHERE id=actor AND "isAdmin") THEN RAISE EXCEPTION 'Administrator required'; END IF;
  SELECT * INTO STRICT template FROM forgia_private.blueprint;
  INSERT INTO public.forgia_organization(id,schema_name,schema_version,migration_state)
    VALUES(tenant,target,template.version,'ready');
  EXECUTE format('CREATE SCHEMA %I',target);
  PERFORM set_config('search_path',quote_ident(target),true);
  EXECUTE format('CREATE VIEW "user" AS SELECT u.id,u.name,u.email,u."emailVerified",u.image,u."createdAt",u."updatedAt",u."twoFactorEnabled",
    (u."isAdmin" OR coalesce(m.is_admin,false)) AS "isAdmin", u."isAdmin" AS "isInstallationAdmin"
    FROM public."user" u LEFT JOIN public.forgia_organization_member m ON m.person_id=u.id AND m.organization_id=%L
    WHERE u."isAdmin" OR m.person_id IS NOT NULL', tenant);
  CREATE TABLE forgia_migration(name text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now());
  FOR script IN SELECT value FROM jsonb_array_elements(template.scripts) LOOP
    EXECUTE script->>'sql';
    INSERT INTO forgia_migration(name,checksum) VALUES(script->>'name',script->>'checksum');
  END LOOP;
  INSERT INTO forgia_instance(id,name,description) VALUES(1,title,description_value);
  PERFORM forgia_private.grant_tenant(tenant,verifier);
END $$;
REVOKE ALL ON FUNCTION public.forgia_provision FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.forgia_provision TO forgia_app;

GRANT EXECUTE ON FUNCTION public.forgia_outstanding_count TO forgia_tenant;
GRANT SELECT ON public.forgia_queue_positions TO forgia_tenant;
