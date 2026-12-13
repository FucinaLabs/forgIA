-- The initial company's business tables remain in public to preserve existing data.
CREATE TABLE public.forgia_company (
  id uuid PRIMARY KEY,
  schema_name text NOT NULL UNIQUE CHECK (schema_name ~ '^company_[a-z0-9_]+$'),
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.forgia_company(id, schema_name)
VALUES ('00000000-0000-4000-8000-000000000001', 'company_default');
CREATE TABLE public.forgia_company_member (
  company_id uuid NOT NULL REFERENCES public.forgia_company(id),
  person_id text NOT NULL REFERENCES public."user"(id) ON DELETE CASCADE,
  is_admin boolean NOT NULL DEFAULT false,
  PRIMARY KEY(company_id, person_id)
);
INSERT INTO public.forgia_company_member(company_id, person_id)
SELECT '00000000-0000-4000-8000-000000000001', id FROM public."user";
CREATE SCHEMA company_default;
CREATE VIEW company_default."user" AS
SELECT u.id, u.name, u.email, u."emailVerified", u.image, u."createdAt", u."updatedAt",
       u."twoFactorEnabled", (u."isAdmin" OR coalesce(m.is_admin, false)) AS "isAdmin",
       u."isAdmin" AS "isInstallationAdmin"
FROM public."user" u LEFT JOIN public.forgia_company_member m
ON m.person_id = u.id AND m.company_id = '00000000-0000-4000-8000-000000000001'
WHERE u."isAdmin" OR m.person_id IS NOT NULL;
-- Registration and its initial membership are atomic, also for the initial setup.
CREATE FUNCTION public.forgia_register_membership() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.forgia_company_member(company_id, person_id)
  VALUES (coalesce(nullif(current_setting('forgia.company_id', true), ''),
          '00000000-0000-4000-8000-000000000001')::uuid, NEW.id);
  RETURN NEW;
END $$;
CREATE TRIGGER forgia_register_membership AFTER INSERT ON public."user"
FOR EACH ROW EXECUTE FUNCTION public.forgia_register_membership();
