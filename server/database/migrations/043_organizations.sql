ALTER TABLE public.forgia_company RENAME TO forgia_organization;
ALTER TABLE public.forgia_company_member RENAME TO forgia_organization_member;
ALTER TABLE public.forgia_organization_member RENAME COLUMN company_id TO organization_id;
ALTER TABLE public.forgia_repository_key RENAME COLUMN company_id TO organization_id;
ALTER TABLE public.forgia_impersonation_preview RENAME COLUMN company_id TO organization_id;
ALTER TABLE public.forgia_impersonation_action RENAME COLUMN company_id TO organization_id;
ALTER TABLE public.forgia_role_preview RENAME COLUMN company_id TO organization_id;
ALTER TABLE public.forgia_diagnostic RENAME COLUMN company_id TO organization_id;

-- Keep legacy names available to historical SQL and the original registration trigger.
CREATE VIEW public.forgia_company AS SELECT * FROM public.forgia_organization;
CREATE VIEW public.forgia_company_member AS
  SELECT organization_id AS company_id, person_id, is_admin FROM public.forgia_organization_member;
CREATE OR REPLACE FUNCTION public.forgia_register_membership() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.forgia_organization_member(organization_id, person_id)
  VALUES (coalesce(nullif(current_setting('forgia.organization_id', true), ''),
          '00000000-0000-4000-8000-000000000001')::uuid, NEW.id);
  RETURN NEW;
END $$;
