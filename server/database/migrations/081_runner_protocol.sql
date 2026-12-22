-- Installation scope. Registration is not authority to execute a tenant's work.
CREATE TABLE public.forgia_runner (
 id uuid PRIMARY KEY,
 organization_id uuid REFERENCES public.forgia_organization(id) ON DELETE CASCADE,
 name text NOT NULL,
 bootstrap boolean NOT NULL DEFAULT false,
 invite_hash text UNIQUE, invite_until timestamptz,
 key_hash text, certificate text, fingerprint text UNIQUE, expires_at timestamptz,
 next_key_hash text, next_certificate text, next_fingerprint text UNIQUE, next_until timestamptz,
 last_seen timestamptz, draining boolean NOT NULL DEFAULT false, revoked_at timestamptz,
 version integer, available boolean NOT NULL DEFAULT false,
 interview integer NOT NULL DEFAULT 0 CHECK(interview BETWEEN 0 AND 1024),
 implementation integer NOT NULL DEFAULT 0 CHECK(implementation BETWEEN 0 AND 1024),
 CHECK (NOT bootstrap OR organization_id IS NULL)
);
CREATE UNIQUE INDEX forgia_runner_bootstrap ON public.forgia_runner(bootstrap) WHERE bootstrap;
CREATE TABLE public.forgia_runner_binding (
 runner_id uuid REFERENCES public.forgia_runner(id) ON DELETE CASCADE,
 organization_id uuid REFERENCES public.forgia_organization(id) ON DELETE CASCADE,
 enabled boolean NOT NULL DEFAULT false, live_until timestamptz, authorized_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (organization_id,runner_id)
);
-- One message per operation of an existing leased job, never a second job queue.
CREATE TABLE public.forgia_runner_exchange (
 id uuid PRIMARY KEY, runner_id uuid NOT NULL REFERENCES public.forgia_runner(id),
 organization_id uuid NOT NULL REFERENCES public.forgia_organization(id) ON DELETE CASCADE,
 job_id uuid NOT NULL REFERENCES public.forgia_implementation_job(id) ON DELETE CASCADE,
 attempt integer NOT NULL, provider text, request_encrypted bytea, accepted_at timestamptz,
 response_encrypted bytea, renewed_at timestamptz, receipt_hash text, finished_at timestamptz, cursor integer NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX forgia_runner_pending ON public.forgia_runner_exchange(runner_id,created_at) WHERE finished_at IS NULL;
CREATE INDEX forgia_runner_exchange_job ON public.forgia_runner_exchange(job_id,attempt);
CREATE TABLE public.forgia_runner_event (
 organization_id uuid NOT NULL, exchange_id uuid NOT NULL REFERENCES public.forgia_runner_exchange(id) ON DELETE CASCADE,
 sequence bigserial UNIQUE, position integer NOT NULL, payload_encrypted bytea NOT NULL, digest text NOT NULL, PRIMARY KEY(exchange_id,position)
);
