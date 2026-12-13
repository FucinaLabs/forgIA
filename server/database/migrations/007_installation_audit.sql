-- Global account security and company administration are distinct from company activity.
CREATE TABLE public.forgia_installation_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id text REFERENCES public."user"(id), action text NOT NULL, target_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
