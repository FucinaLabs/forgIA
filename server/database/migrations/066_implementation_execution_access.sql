-- Organization scope. A reconnect may reuse the same provider revision.
ALTER TABLE forgia_ai_connection ADD COLUMN connection_instance uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE forgia_implementation ADD COLUMN execution_client_id uuid;
ALTER TABLE forgia_implementation ADD COLUMN execution_connections jsonb;
UPDATE forgia_implementation i SET execution_client_id=p.client_id,
    execution_connections=coalesce((
      SELECT jsonb_object_agg(provider,connection_instance::text||':'||revision::text)
      FROM forgia_ai_connection WHERE owner_id=i.owner_id
    ),'{}'::jsonb)
FROM forgia_project p WHERE i.project_id=p.id AND i.state IN ('queued','running');
