-- Only the PostgreSQL initialization container receives administrator credentials.
\getenv app FORGIA_DB_APP_PASSWORD
\getenv migrator FORGIA_DB_MIGRATOR_PASSWORD
\getenv scheduler FORGIA_DB_SCHEDULER_PASSWORD
BEGIN;
CREATE ROLE forgia_owner NOLOGIN;
CREATE ROLE forgia_provisioner NOLOGIN CREATEROLE;
CREATE ROLE forgia_tenant NOLOGIN;
CREATE ROLE forgia_app LOGIN PASSWORD :'app';
CREATE ROLE forgia_scheduler LOGIN PASSWORD :'scheduler';
CREATE ROLE forgia_migrator LOGIN NOINHERIT PASSWORD :'migrator';
GRANT forgia_owner TO forgia_migrator;
GRANT forgia_tenant TO forgia_provisioner WITH ADMIN TRUE, INHERIT FALSE, SET FALSE;
REVOKE ALL ON DATABASE :"DBNAME" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"DBNAME" TO forgia_app, forgia_scheduler, forgia_migrator, forgia_tenant;
GRANT CREATE ON DATABASE :"DBNAME" TO forgia_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO forgia_owner;
GRANT USAGE ON SCHEMA public TO forgia_app, forgia_scheduler, forgia_tenant;
CREATE SCHEMA forgia_private AUTHORIZATION forgia_owner;
REVOKE ALL ON SCHEMA forgia_private FROM PUBLIC;
GRANT USAGE ON SCHEMA forgia_private TO forgia_provisioner;
ALTER DEFAULT PRIVILEGES FOR ROLE forgia_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

CREATE FUNCTION forgia_private.create_login(tenant uuid, verifier text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  login_name text := 'forgia_org_' || replace(tenant::text, '-', '');
BEGIN
  IF verifier IS NULL OR verifier !~ '^SCRAM-SHA-256[$]4096:' THEN RAISE EXCEPTION 'Invalid verifier'; END IF;
  EXECUTE format('CREATE ROLE %I LOGIN PASSWORD %L IN ROLE forgia_tenant', login_name, verifier);
END $$;
ALTER FUNCTION forgia_private.create_login OWNER TO forgia_provisioner;
REVOKE ALL ON FUNCTION forgia_private.create_login FROM PUBLIC;
GRANT EXECUTE ON FUNCTION forgia_private.create_login TO forgia_owner;
COMMIT;
