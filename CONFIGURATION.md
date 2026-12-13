# ForgIA configuration

Copy [.env.example](.env.example) to `.env`. Docker Compose reads this file automatically. Only the four secrets require values on a fresh localhost installation; the remaining settings have defaults. The application is built inside Docker.

After editing runtime settings, wait for active turns to finish and run:

```sh
docker compose up --build -d --wait
```

Services may be recreated. Do not treat this as a zero-downtime update or restart during active work. `.env` interpolation configures Compose; variables are forwarded only to the services that need them.

## Secrets

| Variable                 | Default  | Purpose                                                                                                    |
| ------------------------ | -------- | ---------------------------------------------------------------------------------------------------------- |
| `FORGIA_DB_PASSWORD`     | Required | PostgreSQL password; use hex to avoid URL-escaping issues in the generated connection URL.                 |
| `BETTER_AUTH_SECRET`     | Required | Session protection and encryption of authentication factors and saved credentials. At least 32 characters. |
| `FORGIA_BOOTSTRAP_TOKEN` | Required | At least 32 characters; enter in the first-administrator setup screen.                                     |
| `FORGIA_PI_TOKEN`        | Required | At least 32 hexadecimal characters; internal coordinator/worker authentication.                            |

Use four distinct random values. Back up the database together with `BETTER_AUTH_SECRET`. Changing it can make existing credentials and authentication factors unusable. Changing the database password in `.env` does not change the password of an already initialized PostgreSQL volume.

A one-shot service initializes `FORGIA_PI_TOKEN` in a dedicated volume, mounted read-only by the runtime services. It rejects a value different from the one already initialized. Restore the original value if startup reports a mismatch; this is not an automatic rotation mechanism. Never delete existing data volumes to fix a configuration error.

## Application and access

| Variable               | Default                 | Purpose                                                                |
| ---------------------- | ----------------------- | ---------------------------------------------------------------------- |
| `COMPOSE_PROJECT_NAME` | `forgia`                | Installation identity used for containers, networks, and volumes.      |
| `FORGIA_URL`           | `http://localhost:3000` | Exact browser origin, without a path. Non-local domains require HTTPS. |
| `FORGIA_BIND_ADDRESS`  | `0.0.0.0`               | Host interface on which the web port is published.                     |
| `FORGIA_PORT`          | `3000`                  | Host web port; container port remains 3000.                            |
| `FORGIA_TRUST_PROXY`   | `false`                 | Trust forwarded client information only behind a trusted proxy.        |

For a different localhost port, change both `FORGIA_PORT` and `FORGIA_URL`. Behind a reverse proxy on the same host, use `FORGIA_BIND_ADDRESS=127.0.0.1` where appropriate. Proxy containers on a shared network can instead reach the service internally; configure this with your own Compose override. Enabling proxy trust does not configure TLS or prevent direct access.

Keep `COMPOSE_PROJECT_NAME` stable. Changing it selects different named volumes and can make an existing installation appear empty; it does not migrate data.

## AI worker sizing

Configure the pool in `.env`:

```dotenv
FORGIA_AI_WORKERS=2
FORGIA_AI_WORKER_MEMORY_MB=512
FORGIA_AI_WORKER_CPUS=1
```

`FORGIA_AI_WORKERS` accepts 1–100 and controls both the Compose replicas and the coordinator's maximum simultaneous turns. Each container runs a small HTTP supervisor and starts a fresh process for one turn at a time. When the pool is full, the request fails as busy; there is no durable queue or automatic retry. An idle conversation does not occupy a worker. Changing these values requires running `docker compose up --build -d --wait` again, after active turns have finished; changing limits can recreate worker containers and interrupt active work.

| Worker count | Sum of default RAM ceilings | Sum of default CPU quotas |
| ------------ | --------------------------- | ------------------------- |
| 1            | 512 MiB                     | 1 CPU                     |
| 2            | 1 GiB                       | 2 CPUs                    |
| 4            | 2 GiB                       | 4 CPUs                    |

These are enforced ceilings, not measured average consumption or reserved resources. Each worker's limit includes its supervisor, turn process, and 64 MiB temporary filesystem. Add capacity for the web application, PostgreSQL, coordinator, operating system, and image builds. Models run at the connected AI provider; workers do not load model weights locally.

Start with one worker for a small installation and observe a representative interview:

```sh
docker compose stats ai-worker forgia pi-coordinator database
```

Increase the count for more simultaneous turns only when the host has spare RAM and CPU. Increase `FORGIA_AI_WORKER_MEMORY_MB` if representative turns exceed the per-container memory limit. Average idle/active consumption and minimum host capacity have not been benchmarked; the test suite uses synthetic repositories and an AI fixture, not a production load benchmark.

Workers run as a non-root user with a read-only root filesystem, dropped capabilities, a process limit, and memory/CPU caps. Turn data and credentials stay in process memory; a new process is used for each turn and killed on timeout or disconnection. Processes within a worker share its container identity and temporary filesystem. This is not a separate container or VM boundary per turn. The AI has only controlled read/search tools: arbitrary shell execution and repository extensions are not enabled.

## Additional worker controls

| Variable                  | Default  | Purpose                                                                                               |
| ------------------------- | -------- | ----------------------------------------------------------------------------------------------------- |
| `FORGIA_AI_WORKER_PIDS`   | `64`     | Per-worker container process/thread limit. Keep enough headroom for Node and the fresh child process. |
| `FORGIA_AI_WORKER_TMP_MB` | `64`     | Per-worker temporary filesystem size in MiB, counted within its memory ceiling.                       |
| `FORGIA_PI_TIMEOUT_MS`    | `110000` | Supervisor and coordinator deadline, integer 1000–120000 milliseconds.                                |

The agent also has a fixed 90-second processing timer. Increasing the supervisor deadline does not extend that timer. Lower deadlines can interrupt normal work. Container resource values are validated by Docker; invalid values prevent startup. Read-only filesystems, dropped capabilities, and internal network topology are fixed deployment protections, not tuning switches.

## SMTP

| Variable        | Default | Purpose                                                     |
| --------------- | ------- | ----------------------------------------------------------- |
| `SMTP_HOST`     | Empty   | Global SMTP server; empty disables global delivery.         |
| `SMTP_PORT`     | `587`   | SMTP server port.                                           |
| `SMTP_SECURE`   | `false` | `false`: STARTTLS; `true`: implicit TLS, commonly port 465. |
| `SMTP_USER`     | Empty   | Server account, if required.                                |
| `SMTP_PASSWORD` | Empty   | Server account password.                                    |
| `SMTP_FROM`     | Empty   | Sender address accepted by the SMTP server.                 |

Company-specific SMTP settings in the application take precedence. Manual invitation-link sharing remains available without email delivery. Use valid TLS certificates; this template does not disable certificate checks.

## Integrations

| Variable                    | Default | Purpose                                                           |
| --------------------------- | ------- | ----------------------------------------------------------------- |
| `FORGIA_JIRA_CLIENT_ID`     | Empty   | Installation Jira Cloud OAuth 2.0 3LO app client ID.              |
| `FORGIA_JIRA_CLIENT_SECRET` | Empty   | Installation Jira app client secret.                              |
| `FORGIA_GIT_CA_FILE`        | Empty   | Path inside the web container to a trusted company Git CA bundle. |

Register the Jira callback as `FORGIA_URL/api/ticketing/jira/callback`, with classic scopes `read:jira-work`, `write:jira-work`, `read:jira-user`, and `offline_access`. Users authorize their personal accounts in the application. Personal AI and ticketing credentials are configured in ForgIA, not shared through `.env`.

A custom CA path also requires a read-only mount of your bundle through a Compose override. Setting the variable alone does not copy a host file into the container.

## Internal settings

The distributed Compose stack fixes service names, internal ports, token paths, worker discovery, and the pool backend. These contracts are not included in the operator template because changing one side can break discovery, authentication, health checks, or the shipped skill.
