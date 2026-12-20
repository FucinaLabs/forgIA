-- Derived indexes are rebuilt from business rows on selective restore.
CREATE TABLE public.forgia_recovery_due (
  organization_id uuid NOT NULL REFERENCES public.forgia_organization(id) ON DELETE CASCADE,
  implementation_id uuid NOT NULL,
  pushing boolean NOT NULL,
  due_at timestamptz NOT NULL,
  PRIMARY KEY (organization_id,implementation_id)
);
CREATE INDEX forgia_recovery_time ON public.forgia_recovery_due(due_at,organization_id);
CREATE TABLE public.forgia_interview_locator (
  organization_id uuid NOT NULL REFERENCES public.forgia_organization(id) ON DELETE CASCADE,
  interview_id uuid NOT NULL,
  PRIMARY KEY(interview_id,organization_id)
);
CREATE TABLE public.forgia_housekeeping (
  organization_id uuid PRIMARY KEY REFERENCES public.forgia_organization(id) ON DELETE CASCADE,
  due_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1
);
CREATE INDEX forgia_housekeeping_time ON public.forgia_housekeeping(due_at,organization_id);
CREATE TABLE public.forgia_periodic (
  task text PRIMARY KEY, next_run timestamptz NOT NULL DEFAULT '-infinity', policy text
);
INSERT INTO public.forgia_periodic(task) VALUES ('recovery'),('cleanup'),('housekeeping');

CREATE FUNCTION public.forgia_index_work() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE org uuid;
BEGIN
  SELECT id INTO STRICT org FROM public.forgia_organization WHERE schema_name=TG_TABLE_SCHEMA;
  IF TG_TABLE_NAME='forgia_implementation' THEN
    IF TG_OP<>'INSERT' THEN
      DELETE FROM public.forgia_recovery_due WHERE organization_id=org AND implementation_id=OLD.id;
    END IF;
    IF TG_OP<>'DELETE' AND NEW.state IN ('queued','pushing') THEN
      INSERT INTO public.forgia_recovery_due VALUES
        (org,NEW.id,NEW.state='pushing',NEW.updated_at+CASE WHEN NEW.state='pushing' THEN interval '15 minutes' ELSE interval '2 minutes' END);
    END IF;
  ELSIF TG_TABLE_NAME='forgia_interview' THEN
    IF TG_OP<>'INSERT' THEN
      DELETE FROM public.forgia_interview_locator WHERE organization_id=org AND interview_id=OLD.id;
    END IF;
    IF TG_OP<>'DELETE' THEN
      INSERT INTO public.forgia_interview_locator VALUES(org,NEW.id);
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE FUNCTION public.forgia_wake_cleanup() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  INSERT INTO public.forgia_housekeeping AS h(organization_id)
  SELECT id FROM public.forgia_organization WHERE schema_name=TG_TABLE_SCHEMA
  ON CONFLICT(organization_id) DO UPDATE SET due_at=least(h.due_at,now()), revision=h.revision+1;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.forgia_index_work(),public.forgia_wake_cleanup() FROM PUBLIC;
