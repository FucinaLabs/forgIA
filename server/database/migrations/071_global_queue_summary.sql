-- The admission limit must include jobs hidden by the tenant policy.
CREATE FUNCTION public.forgia_outstanding_count() RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
 SELECT count(*) FROM public.forgia_implementation_job WHERE state IN ('queued','running')
$$;
CREATE VIEW public.forgia_queue_positions WITH (security_barrier=true) AS
 SELECT id,pos,total FROM (
   SELECT id,organization_id,row_number() OVER (ORDER BY priority DESC,created_at,id) AS pos,
     count(*) OVER () AS total FROM public.forgia_implementation_job WHERE state='queued'
 ) q WHERE 'forgia_org_' || replace(organization_id::text,'-','') = session_user;

ALTER TABLE public.forgia_diagnostic VALIDATE CONSTRAINT diagnostic_no_plaintext;
ALTER TABLE public.forgia_diagnostic ALTER COLUMN details_encrypted SET NOT NULL;
