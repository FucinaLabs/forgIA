-- Suspended queues retain their jobs without consuming all admission slots.
-- A live lease still consumes capacity until it finishes or expires.
CREATE OR REPLACE FUNCTION public.forgia_outstanding_count() RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
 SELECT count(*) FROM public.forgia_implementation_job j WHERE j.state IN ('queued','running')
 AND ((j.state='running' AND j.lease_expires_at>now()) OR EXISTS (
   SELECT FROM public.forgia_serving_organization o WHERE o.id=j.organization_id))
$$;
CREATE OR REPLACE VIEW public.forgia_queue_positions WITH (security_barrier=true) AS
 SELECT id,pos,total FROM (
   SELECT j.id,j.organization_id,row_number() OVER (ORDER BY j.priority DESC,j.created_at,j.id) AS pos,
     count(*) OVER () AS total FROM public.forgia_implementation_job j
     JOIN public.forgia_serving_organization o ON o.id=j.organization_id WHERE j.state='queued'
 ) q WHERE 'forgia_org_' || replace(organization_id::text,'-','') = session_user;
