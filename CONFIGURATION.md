# ForgIA configuration

Copy [.env.example](.env.example) to `.env`. Docker Compose reads this file automatically. Only the seven secrets require values on a fresh localhost installation; the remaining settings have defaults. The application is built inside Docker.

After editing runtime settings, wait for active turns to finish and run:

```sh
docker compose up --build -d --wait
```

Services may be recreated. Do not treat this as a zero-downtime update or restart during active work. `.env` interpolation configures Compose; variables are forwarded only to the services that need them.

## PostgreSQL 17

This development release requires a fresh database and a fresh set of volumes. Keep any earlier installation offline and separate. Generate a new environment with `node scripts/configure.mjs` or enter independent hexadecimal passwords in the template. Preserve all seven secrets. Changing an environment value alone does not rotate existing PostgreSQL logins.

Only the PostgreSQL entrypoint bootstraps roles. The one-shot migrator assumes the non-login owner role. The web service receives the application and scheduler credentials. Tenant passwords are derived from the application password and organization UUID. A database login for one organization cannot access another schema. The web process remains a trusted boundary because it can derive all tenant logins.

Before subsequent upgrades stop the old application and workers on **every replica** after draining operations. Take a consistent backup. Run `docker compose up --build -d --wait`. The migrator coordinates two sessions, checks installed SQL checksums and commits by schema. The web service checks the global release before serving traffic. A global migration error stops startup. If a tenant fails verification and another tenant can serve the exact release, the migrator logs `schema-upgrade-degraded` and exits successfully. Monitor this event even when Compose reports success. Inspect failures with `docker compose logs migrator` and the following query from an administrative session.

```sql
SELECT id, database_key, maintenance, migration_state, migration_ms, schema_version
FROM public.forgia_organization ORDER BY migration_state, id;
```

Correct the underlying problem and rerun the same migration image. A recorded migration missing from the release blocks the affected scope. Only ready, matching local schemas outside maintenance appear in `public.forgia_serving_organization`. Explicit requests for a suspended organization return HTTP 503. To suspend new requests and job claims for one organization, use an administrative psql session with its UUID in the `organization_id` variable.

```sql
UPDATE public.forgia_organization SET maintenance = true WHERE id = :'organization_id' RETURNING id;
```

Check the returned ID. Drain existing work before servicing the organization. Set the same flag to `false` to resume after verification. This flag persists across migrations. Keep `database_key` at its default `local`. Never downgrade in place, edit a deployed migration or force the ready flag. Large indexes can block writes until commit. Keep a reserve for maintenance and recovery outside the web budgets. Each replica has a separate connection budget. The periodic `database-budget` diagnostic reports open and busy connections, queue depth, rejected requests and accumulated wait time in milliseconds.

Each process also logs `database-usage` by organization, database destination and source every minute with activity. Counters cover successful checkouts, failed acquisitions, time to acquire a connection (`waitMs`) and time held (`heldMs`). Aggregate across replicas. These durations include client time and cannot measure PostgreSQL CPU.

### Capacity rehearsal

With the project Node version, `npm ci` and local Docker, run `npm run test:scale` on a test host with several GiB free. It creates a disposable PostgreSQL 17 cluster on loopback with two CPUs, 1 GiB RAM, default lock settings and query statistics enabled. Allow tens of minutes for the run.

The benchmark provisions 100, 500 and 1,000 organizations incrementally. JSON output includes preparation time for each new batch, directory latency and query count, recovery candidate lookup latency, tenant query latency, sampled peak connections, database size and the time to apply a missing index. It injects a checksum mismatch into one schema and verifies recovery. The load uses two independent budgets of 12 tenant sessions in one process, 48 concurrent requests and a short synthetic SQL delay. This measures database behavior with minimal records. Validate your own hardware, history, file volumes and replica count separately.

For large installations, rehearse a full dump and restore before upgrades. PostgreSQL may need additional shared lock capacity for operations spanning all schemas in one transaction. Size `max_locks_per_transaction` for the actual object count on both servers before the rehearsal. Changes to this setting require a database restart.

## Secrets

| Variable                 | Default  | Purpose                                                                                                    |
| ------------------------ | -------- | ---------------------------------------------------------------------------------------------------------- |
| `FORGIA_DB_PASSWORD`     | Required | PostgreSQL password; use hex to avoid URL-escaping issues in the generated connection URL.                 |
| `FORGIA_DB_APP_PASSWORD` | Required | Separate application password and key for tenant login derivation. Back up securely. |
| `FORGIA_DB_MIGRATOR_PASSWORD` | Required | Migration login. Never supplied to the web process. |
| `FORGIA_DB_SCHEDULER_PASSWORD` | Required | Job scheduler login. |
| `FORGIA_DB_ORG_CONNECTIONS` | `30` | Physical tenant connections per web process (1–500). Reserve 16 more per process for auth, scheduler and locks, plus migration and operational headroom. |
| `BETTER_AUTH_SECRET`     | Required | Session protection and encryption of authentication factors and saved credentials. At least 32 characters. |
| `FORGIA_BOOTSTRAP_TOKEN` | Required | At least 32 characters; enter in the first-administrator setup screen.                                     |
| `FORGIA_PI_TOKEN`        | Required | At least 32 hexadecimal characters; internal coordinator/worker authentication.                            |
| `FORGIA_PI_TOKEN_PREVIOUS` | Empty  | Optional previous runtime token accepted alongside `FORGIA_PI_TOKEN` during zero-downtime rotation.        |
| `FORGIA_ENCRYPTION_KEY`  | Fallback: `BETTER_AUTH_SECRET` | Optional master data-encryption key (≥32 chars) used by default for `FGK1` envelopes. |
| `FORGIA_ENCRYPTION_KEY_ID` | `k1`   | Active key identifier written into new `FGK1` envelopes (`1–32` chars `[a-zA-Z0-9_-]`).                    |
| `FORGIA_ENCRYPTION_KEYS` | Empty    | Optional JSON map `{ "<keyId>": "<secret>" }` of previous read-only keys during rotation.                 |
| `FORGIA_DB_CREDENTIALS_KEY` | Fallback: `FORGIA_ENCRYPTION_KEY` | Dedicated key for Git, ticketing, and AI credentials in PostgreSQL.                     |
| `FORGIA_REPOSITORY_HMAC_KEY` | Fallback: `FORGIA_DB_CREDENTIALS_KEY` | Dedicated HMAC key for `forgia_repository_key.identity_hash`; keep stable across credential rotations. |
| `FORGIA_SMTP_KEY`        | Fallback: `FORGIA_ENCRYPTION_KEY` | Dedicated key for encrypted organization SMTP passwords.                                |
| `FORGIA_KNOWLEDGE_KEY`   | Fallback: `FORGIA_ENCRYPTION_KEY` | Dedicated key for encrypted project and organization knowledge.                         |
| `FORGIA_FILES_KEY`       | Fallback: `FORGIA_ENCRYPTION_KEY` | Dedicated key for encrypted logos and interview attachments on `forgia-files`.          |
| `FORGIA_DIAGNOSTICS_KEY` | Fallback: `FORGIA_ENCRYPTION_KEY` | Dedicated key for encrypted technical diagnostic records.                               |
| `FORGIA_SESSION_ENCRYPTION_KEY` | Fallback: `BETTER_AUTH_SECRET` | Optional dedicated key for encrypting Pi session transcripts (`FGENC3`) in `pi-sessions`. Back up together with `pi-sessions`. |
| `FORGIA_SESSION_KEY_ID`  | `k1`     | Active key identifier written into new `FGENC3` session files.                                             |
| `FORGIA_SESSION_PREVIOUS_KEYS` | Empty | Optional JSON map `{ "<keyId>": "<secret>" }` of previous read-only session keys during rotation.      |

Use distinct random values. See [Backup and recovery](#backup-and-recovery) for the complete backup set. New writes use the versioned `FGK1` (HKDF-SHA256 + AES-256-GCM) and `FGENC3` formats; legacy `v1`/SMTP/`FGENC1`/`FGENC2` payloads remain readable and DB rows are gradually re-encrypted hourly under the active `keyId`. Keep `FORGIA_REPOSITORY_HMAC_KEY` stable unless you also plan to rebuild `forgia_repository_key.identity_hash`. Changing the database password in `.env` does not change the password of an already initialized PostgreSQL volume.

A one-shot service initializes `FORGIA_PI_TOKEN` in a dedicated volume, mounted read-only by the runtime services. It rejects a value different from the one already initialized. Restore the original value if startup reports a mismatch; this is not an automatic rotation mechanism. Never delete existing data volumes to fix a configuration error.

## Backup and recovery

Take the database, files and configuration at the same recovery point. Unpublished work may exist only on this host. Secure backups as sensitive data, including repository contents. Keep decryption keys in a separately protected store with the same recovery point identifier.

### Capture a consistent backup

1. Block new requests and scheduled work on every replica. Let active operations finish, record unresolved external actions and stop application, coordinator and worker processes before copying state. Keep PostgreSQL available for a logical dump. Disabling the implementation scheduler alone leaves other writers active.
2. Save the exact app version, Compose configuration, project name, custom mounts, key IDs and access to secrets. Preserve `BETTER_AUTH_SECRET`, every configured encryption key and previous key map, `FORGIA_REPOSITORY_HMAC_KEY`, session keys and their IDs, and the runtime authentication configuration. Preserve the matching `pi-token` volume or initialize a fresh volume with the matching token. Protect any database role credentials separately.
3. Dump the entire PostgreSQL database with `pg_dump -Fc`. Include all schemas, views, migration records, sequences, jobs and checkpoints. Record the required roles, ownership and grants separately. Preserve the installation-wide step identity sequence. Copying a live PostgreSQL data directory can produce an inconsistent backup.
4. Archive `forgia-files` (including attachments, logos, implementation artifacts and protected `impl-git` metadata), `impl-workspaces` including all selected generations, `pi-sessions`, `impl-sessions` and `pi-repos`. Preserve numeric ownership, modes and links. Keep the same in-container paths. `impl-steps` is temporary scratch space. Never import an unfinished step as an accepted workspace.
5. Record checksums and a protected manifest of the database dump, volumes, versions and key references. Verify that every item belongs to the same backup before re-enabling writers.

### Restore in isolation

Restore to a separate network and empty volumes. Keep clients, outbound integration traffic and old workers disconnected. Restore roles and the full dump into a fresh database using `pg_restore --exit-on-error --single-transaction`. Recreate the mounts and keys before starting the matching application version. Keep `FORGIA_IMPL_SCHEDULER_ENABLED=false` on all web replicas during inspection.

Verify migration checksums, tenant membership and data, repository identities, selected workspace generations and their protected Git objects. Decrypt a sample of each data type with the corresponding key versions. Compare stored patch digests, trees and commit IDs with the restored files. Stop on any mismatch. Avoid reusing a step identity that could still exist on the old host.

Reconcile external operations since the backup instant, including any interrupted ticket write or push. Verify destination, branch and exact SHA on the remote or compare ticket IDs and contents before allowing a retry. A restored database may predate a successful remote write. Leave ambiguous operations paused for manual reconciliation. Only after these checks should one installation regain access to the integrations, scheduler and users.

### Offline organization export and restore

Run `node scripts/tenant-archive.mjs export <uuid> <new-archive>` from the checked-out release with dependencies installed. Stop all replicas, workers and other database clients. Rejecting concurrent clients is a safety check, not a way to prevent new connections. Block external traffic and further connections for the entire operation. Use a protected operating system account and an independent full backup.

Set the following environment variables only in the maintenance process.

- `FORGIA_MAINTENANCE_URL` supplies the database administrator connection. Keep it out of the web environment.
- `FORGIA_OFFLINE_CONFIRM` must equal the organization UUID.
- `FORGIA_ARCHIVE_KEY` is an independent, randomly generated 64-character hexadecimal key. Save it separately. The archive uses AES-256-GCM. Keep the original application keys and key IDs separately too.
- `FORGIA_OFFLINE_ROOT` must contain the directories `files`, `repos`, `workspaces`, `pi-sessions` and `impl-sessions` corresponding to the five persistent data volumes. Use a single filesystem for staging and restore. Reject symbolic links and special files. Keep the archive outside this tree.

The export includes business records, memberships, scoped diagnostic, metric and audit events, repository keys, jobs, files, protected Git objects and identified runtime sessions. Shared authentication credentials, login sessions, temporary steps, installation audit, preview sessions and external services remain installation-scoped. End impersonation before exporting. A partial archive from a failed export is unusable.

Use `restore` in place of `export` with a separate offline PostgreSQL cluster initialized by the same release. The destination must have matching account IDs, emails and installation administrator status for referenced identities. For an additional organization supply the destination administrator ID in `FORGIA_RESTORE_ADMIN` and the destination application credential in `FORGIA_DB_APP_PASSWORD`. Restore the bootstrap organization before its initial setup. Existing organizations, files and conflicting shared rows cause a failure. Verify ownership and permissions before attaching volumes to services. Pending invitations are revoked. Unfinished jobs are cancelled and implementations paused. Reconcile interrupted publications and ticket writes manually. Verify application decryption and Git integrity before allowing access. After a crash, inspect committed rows, staged directories and destination files before retrying.

Use `retire` only for permanent removal of an additional organization after a successful recovery rehearsal. It requires a **new** archive path. The operation writes and verifies the encrypted export, drops the local schema and login, deletes scoped shared rows, commits and then removes local files. PostgreSQL dependencies outside the schema block retirement. Ensure the volume directories are the actual offline data during retirement. A crash after commit may require manual cleanup of remaining files. The bootstrap organization is required by initial setup and account registration. Shared accounts, installation audit, pre-existing backups and external Git or ticketing resources remain intact.

### Isolated restore test

With the project Node version, dependencies installed via `npm ci`, local Docker, Git and tar, run `npm run test:restore`. The test uses synthetic keys, temporary directories and disposable PostgreSQL 17 containers on random loopback ports. It checks recovery across two organizations, rejects incorrect keys and a mismatched workspace, and repeats stale job recovery. It also exercises encrypted export, retirement with dependency checks and selective restore into a separate cluster. It never uses the active Compose volumes or a real Git or ticketing service. This test exercises storage and recovery logic. Rehearse your own recovery plan separately, including role grants, key rotation, authentication and remote reconciliation.

## Application and access

| Variable                     | Default                 | Purpose                                                                    |
| ---------------------------- | ----------------------- | -------------------------------------------------------------------------- |
| `COMPOSE_PROJECT_NAME`       | `forgia`                | Installation identity used for containers, networks, and volumes.          |
| `FORGIA_URL`                 | `http://localhost:3000` | Exact browser origin, without a path. Non-local domains require HTTPS.     |
| `FORGIA_BIND_ADDRESS`        | `0.0.0.0`               | Host interface on which the web port is published.                         |
| `FORGIA_PORT`                | `3000`                  | Host web port; container port remains 3000.                                |
| `FORGIA_TRUST_PROXY`         | `false`                 | Trust forwarded client information only behind a trusted proxy.            |
| `FORGIA_DIAGNOSTICS_ENABLED` | `true`                  | Enable encrypted technical diagnostics in DB and Monitor → Technical logs. |
| `FORGIA_BRAND_EMBER`         | `#e64819`               | Fixed ember accent color (hex) used in the brand logo gradient.            |
| `FORGIA_FILES_DIR`           | `/var/lib/forgia/files` | Container path for encrypted logos and interview attachments (`forgia-files` volume). |

For a different localhost port, change both `FORGIA_PORT` and `FORGIA_URL`. Behind a reverse proxy on the same host, use `FORGIA_BIND_ADDRESS=127.0.0.1` where appropriate. Proxy containers on a shared network can instead reach the service internally; configure this with your own Compose override. Enabling proxy trust does not configure TLS or prevent direct access.

Keep `COMPOSE_PROJECT_NAME` stable. Changing it selects different named volumes and can make an existing installation appear empty; it does not migrate data.

## AI worker sizing

Configure the pool in `.env`:

```dotenv
FORGIA_AI_WORKERS=2
FORGIA_AI_QUEUE_LIMIT=4
FORGIA_AI_QUEUE_TIMEOUT_MS=20000
FORGIA_AI_WORKER_MEMORY_MB=1024
FORGIA_AI_WORKER_CPUS=1
```

`FORGIA_AI_WORKERS` accepts 1–100 and controls both the Compose replicas and the coordinator's maximum simultaneous turns. Each container runs a small HTTP supervisor and starts a fresh process for one turn at a time. When all workers are busy, `pi-coordinator` holds up to `FORGIA_AI_QUEUE_LIMIT` (0–20, default `4`) requests in a FIFO in-memory queue for up to `FORGIA_AI_QUEUE_TIMEOUT_MS` (500–120000 ms, default `20000`) while reporting `queued` progress to the UI; when the queue is full or the queue wait expires, the request fails with `429 runtime-busy` (no durable queue or automatic retry). Each queued request keeps its turn payload in coordinator RAM until dispatched or cancelled; repositories are read from the shared `pi-repos` volume mounted read-only at `/repos`, and Pi session transcripts are persisted on the shared `pi-sessions` volume at `/sessions`. An idle conversation does not occupy a worker. Changing these values requires running `docker compose up --build -d --wait` again, after active turns have finished; changing limits can recreate worker containers and interrupt active work.

| Worker count | Sum of default RAM ceilings | Sum of default CPU quotas |
| ------------ | --------------------------- | ------------------------- |
| 1            | 1 GiB                       | 1 CPU                     |
| 2            | 2 GiB                       | 2 CPUs                    |
| 4            | 4 GiB                       | 4 CPUs                    |

These are enforced ceilings, not measured average consumption or reserved resources. Each worker's limit includes its supervisor, turn process, and 64 MiB temporary filesystem. Add capacity for the web application, PostgreSQL, coordinator, operating system, and image builds. Models run at the connected AI provider; workers do not load model weights locally.

Start with one worker for a small installation and observe a representative interview:

```sh
docker compose stats ai-worker forgia pi-coordinator database
```

Increase the count for more simultaneous turns only when the host has spare RAM and CPU. Increase `FORGIA_AI_WORKER_MEMORY_MB` if representative turns exceed the per-container memory limit. In a local benchmark with `openai-codex` / `gpt-5.6-luna` (1 worker, 5-minute mixed load), `ai-worker` used ~51–58 MiB RAM idle and peaked at ~166 MiB / 66.7% CPU during active turns (typical turn duration ~14–35 s), while `pi-coordinator` used ~80–115 MiB RAM / up to 18.2% CPU.

Workers run as a non-root user with a read-only root filesystem, dropped capabilities, a process limit, and memory/CPU caps. Provider credentials stay in process memory; conversation content and tool results can be persisted in Pi session transcripts. A new process is used for each turn and killed on timeout or disconnection. Processes within a worker share its container identity and temporary filesystem. This is not a separate container or VM boundary per turn. The AI has only controlled read/search tools: arbitrary shell execution and repository extensions are not enabled.

## AI connection changes

After an upgrade, refresh open browser tabs before changing personal AI settings or selecting a model. Each explicit model choice, configuration update and disconnect must include both `instanceId` and `revision` from the same entry in `GET /api/ai`. Disconnecting and reconnecting a provider creates a new instance even when the model name and revision match. If an update conflicts, reload the list and review the endpoint and model before submitting again. Existing tabs without the instance ID must reload.

## AI exclusions and data sent to providers

Organization administrators configure common rules in **Organization → AI exclusions**. Project administrators add repository rules from **Project → Repositories → AI exclusions**. Both screens show inherited rules separately. Operators can add installation-wide rules using a JSON array in `.env`:

```dotenv
FORGIA_AI_EXCLUDE_PATHS='["/private/", "*.p12"]'
```

The built-in rules exclude `.git/`, `node_modules/`, `.env*` (including example files), `*.pem`, `*.key`, `id_rsa*`, `id_ed25519*`, `.npmrc` and `.pypirc`. Installation, organization, repository and root `.forgiaignore` file rules are additive; lower levels cannot override inherited exclusions. No exclusion changes are required to synchronize a repository: they control AI tool access, not which tracked files Git copies to local storage.

Use one rule per line in the editor or UTF-8 `.forgiaignore` file. Blank lines and lines starting with `#` are ignored. Names without a slash match at any depth; a leading slash or internal slash anchors the rule at the repository root. A trailing slash matches directories; excluded directories also exclude their contents. Supported wildcards are `*`, `?`, and a full `**` path segment for recursive matching. Matching is case-sensitive. Negations (`!`), escapes, square/curly brackets and `..` path segments are rejected. Each configurable level allows up to 100 rules, 256 characters per rule and 8 KiB total. An invalid `.forgiaignore` prevents a new interview from starting. File changes take effect after repository synchronization. `.gitignore` is not used as a security policy.

Each new interview retains its effective rules. Changes apply to new interviews only; older interviews can continue to use files and context permitted by their previous rules. Interviews created before this feature retain their previous policy and show this in the conversation. Start a new interview to apply current rules. Adding another repository to an existing interview's project also requires a new interview.

The selected AI provider receives the interview topic and conversation, included ticket/comments, knowledge and attachments, and permitted tool results, which may include repository code and images. Repository rules do not filter manually added content, material already in conversation history, or copies in other permitted files. The tools do not upload the entire checkout automatically. Public URLs requested through `fetch_url` contact the target website as well. Provider processing and retention depend on the provider and account terms.

Rules apply consistently to direct reads, listings and recursive searches, including multi-repository projects. Symlinks and path traversal are blocked. Text searches pass only authorized files to ripgrep. File enumeration is bounded at 100,000 files/pending directories and tool output is limited. Exclusions are a tool access control, not secret scanning or an OS sandbox: excluded files can remain on the read-only checkout volume for older policies. Protect backups and both `pi-repos` and `pi-sessions` as sensitive storage.

An hourly maintenance pass durably retries Pi session removal after an interview is deleted or published. It also checks up to 100 old session directories per pass against all organizations, removes confirmed orphans after a 24-hour grace period and prunes superseded session epochs. Active and queued sessions cannot be cleaned. Local checkout, staging and backup directories without records are cleaned after 24 hours, up to 100 per pass; live checkouts and recovery backups for missing checkouts are preserved. Failed lookups do not authorize deletion. Failures are recorded in technical diagnostics and retried on a later pass. External Git resources are never deleted.

## Server diagnostics

A `diagnostic-storage-failed` event on application stderr indicates that a diagnostic record could not be saved to the monitor database. Warnings are limited to one per minute and omit the database error details.

ForgIA writes structured `server-error` records to the application container's stderr for errors captured by Nitro with HTTP status 500 or higher and for captured errors outside a request. The record includes a timestamp, request ID when available, HTTP method, status, a fixed error type and application stack frame locations when available. It intentionally excludes error messages, causes, request URLs and payloads, and cannot capture errors that application code catches without reporting or failures that kill the process before it can log. For generic errors shown by the interface, the reference code matches the `requestId` in the record. The interview-specific reference instead matches the `jobId` described below.

Installation and organization administrators (scoped to their authenticated organization) can also inspect structured server and interview diagnostic events under **Monitor → Technical logs** (enabled by default; set `FORGIA_DIAGNOSTICS_ENABLED=false` to disable both database diagnostic writes and the UI tab/API endpoint while keeping container `stderr` logging). This view does not read Docker logs: it stores a versioned, bounded, sanitized subset encrypted with AES-256-GCM in the installation database. Provider raw bodies, conversation text, credentials, PII, and raw unredacted stack traces are excluded; exception messages, nested causes, safe request query parameters, and allowlisted input metadata are sanitized at the value level before storage, and omitted fields or missing context are explicitly indicated. Recording is best effort and limited to 60 events per minute and five concurrent writes per application process; stderr remains the fallback if persistence is unavailable or limited, and degraded logging is surfaced when persistence recovers. An hourly cleanup removes records older than 30 days or beyond the most recent 100,000. Events may temporarily exceed these limits between cleanup runs, and records are not backfilled from existing container logs.

```sh
docker logs --timestamps forgia-forgia-1 2>&1 | grep 'server-error'
```

The framework and individual services may emit additional records in their own formats. Treat logs as potentially sensitive and review them before sharing. Compose configures the Docker `local` driver for the application, coordinator and database with five files of up to 10 MB per container (compression is managed by Docker). Docker logs belong to the container: a recreated or removed container can lose its history. Configure an external log collector if complete container logs must be retained across deployments, with retention and access controls managed by the operator. New logging settings apply when the relevant container is recreated. The AI workers retain their disabled Docker logging configuration.

## Interview diagnostics

When an interview turn fails, inspect the coordinator log from the directory containing `compose.yaml`:

```sh
docker compose logs --since=15m pi-coordinator
```

Look for `interview-turn-failed` and search for the reference code shown in the interview, which is the turn's `jobId`. The record includes a fixed failure `code`, the provider and model. Provider failures can also include an HTTP `providerStatus` and a sanitized `detail` (up to 1,000 characters), including unrecognized provider messages. `diagnostics.trace` records up to 128 agent and turn events, assistant stop reasons and content types, and tool starts, ends, failures and durations. It includes the worker exit code or signal when available. For example, a `tool-end` with `failed: true` identifies a failed tool; `assistant-end` with `stopReason: stop` and empty output or a forced proposal turn missing `propose_ticket` indicates that the model stopped without delivering a usable reply. The trace contains no conversation text, generated text, tool arguments, repository content or credentials. Known credentials, token fields and URLs are redacted from provider details; request bodies, stacks and conversation payloads are not included. Malformed or oversized diagnostics fall back to a fixed code. Events beyond the limit, failures before the worker starts, and events lost when a process or container is killed may leave the trace incomplete.

The web application records `interview-runtime-failed` with the same `jobId`, allowing operators to correlate failures across services. Only fixed, translated guidance reaches the browser.

## Additional worker controls

| Variable                   | Default  | Purpose                                                                                               |
| -------------------------- | -------- | ----------------------------------------------------------------------------------------------------- |
| `FORGIA_AI_WORKER_PIDS`    | `64`     | Per-worker container process/thread limit. Keep enough headroom for Node and the fresh child process. |
| `FORGIA_AI_WORKER_TMP_MB`  | `64`     | Per-worker temporary filesystem size in MiB, counted within its memory ceiling.                       |
| `FORGIA_PI_TIMEOUT_MS`     | `180000` | Supervisor and coordinator deadline, integer 1000–600000 milliseconds.                                |
| `FORGIA_AI_MAX_TOOL_CALLS` | `100`    | Max AI tool calls (`read`, `grep`, `find`, `ls`, `fetch_url`, `propose_ticket`) per turn, integer 0–500 (`0` disables cap). |

The agent processing timer scales automatically with `FORGIA_PI_TIMEOUT_MS` (`timeout - 5000` ms) so cleanup completes before the supervisor ceiling. Lower deadlines can interrupt normal work. Container resource values are validated by Docker; invalid values prevent startup. Read-only filesystems, dropped capabilities, and internal network topology are fixed deployment protections, not tuning switches.

## Runner protocol v1

The Compose service `forgia-runner` enrolls over an internal network using a private bootstrap volume. It has no published port, shell access to the host, database connection, Docker socket or Web checkout. Its identity persists on `runner-node`. Never clone this volume or share it between instances. The Web service keeps the installation issuer on `runner-ca`. Protect both volumes at rest and back them up separately from the database. Discard outstanding invites and reconcile revocations before restoring service. The bootstrap volume is transient and should stay out of backups.

- `FORGIA_RUNNER_MODE` defaults to `self-hosted` in Compose and `off` outside Compose. Only self-hosted mode accepts an installation runner. In `cloud`, omit the bundled node and enroll organization nodes individually.
- `FORGIA_RUNNER_HOST` and `FORGIA_RUNNER_PORT` default to `forgia` and `4343`. Use a stable DNS name that matches the listener certificate. Additional machines need access to that HTTPS listener through a trusted network or TCP pass-through preserving client TLS. A reverse proxy terminating TLS or adding identity headers is incompatible. All Web replicas must use the same issuer, DNS name, clock source and database. Rotate Web processes before the one-year listener certificate expires. Plan a fresh enrollment before replacing the issuer.
- `FORGIA_RUNNER_LEASE_SECONDS`, `FORGIA_RUNNER_RENEW_SECONDS` and `FORGIA_RUNNER_MARGIN_SECONDS` default to 90, 20 and 10. Twice the renewal interval plus the stop margin must be shorter than the lease. Keep the same settings on all replicas. The runner stops work before local expiry, even without network access.
- Protocol v1 uses POST `/v1/runner`, TLS 1.3, a pinned issuer during enrollment and mutual TLS thereafter. Other versions receive 426. Client keys are generated locally. Certificates last seven days. Rotation starts one day before expiry or on SIGHUP, with five minutes to prove possession of a new key. Expiry or revocation requires a new invitation and identity. A revoked offline node cannot deliver a result on reconnect.
- Administrators with MFA can POST JSON to `/api/admin/runners` in the selected organization. Use `{"action":"list"}` to see last contact, availability and ceilings. Use `{"action":"invite","name":"build-1"}` for a single-use invitation valid for ten minutes. Only an installation administrator in self-hosted mode can set `installation` to true or manage shared nodes. Securely transfer the returned `token` and public `ca` in a JSON file with `origins` set to an array of trusted HTTPS origins without a trailing slash. Verify the issuer out of band. Never paste the token into command arguments, logs or a shell history.
- Run `node runner/forgia-runner.ts --state /private/node-1 --bootstrap /private/bootstrap.json --interview 3 --implementation 2 --executor /private/adapter.sock` with the Node version from `.nvmrc` and a dedicated account. Use a private directory and file mode 0600. The daemon removes the bootstrap file after enrollment. Origins are tried in order on transport failures. Use separate directories, volumes and quotas on every node. The Web installation, organization, user and project ceilings still apply.
- The executor is an operator-controlled Unix socket. It receives one validated delivery via POST `/v1/execute` and streams newline-terminated JSON frames containing `event` followed by one `value`. Closing the stream must stop execution. The adapter must independently enforce scope, local exclusions, storage isolation and resource limits. A workspace inspection returns `present` and `rules`. The current build ships the control protocol and an isolated test adapter. Without an adapter a node is online but unavailable. Interactive capacity is advertised separately. The existing interview runtime and production Git storage remain in use.
- **Only authorize a node with a working implementation adapter.** Use `{"action":"authorize","runnerId":"…","enabled":true}` per organization. Once an organization has a binding, new assignments require an authorized available node even after disabling the binding. Existing workspaces stay pinned. Use `drain` with `runnerId` and `draining:true` to finish active work, then inventory workspaces and stop the process. Use `revoke` with `runnerId` to invalidate an identity across all bindings. Revocation does not erase offline storage. Do not copy identity files or transparently restart work on another host.

## Implementation worker pool

The multi-agent implementation module runs on a dedicated pool (`impl-coordinator` and `impl-worker`) isolated from `ai-worker` so long-running builds/tests never starve interactive interviews:

| Variable | Default | Purpose |
| --- | --- | --- |
| `FORGIA_IMPL_WORKERS` | `1` | Worker replicas and installation-wide ceiling for running implementation jobs (`1–32`). Use the same limits on all application replicas. |
| `FORGIA_IMPL_PATCH_CHECK` | `report` | Run Git's built-in patch check before human review. Choose `off`, `report` or `required`. |
| `FORGIA_IMPL_MAX_CONCURRENT_PER_ORG` | `2` | Per-organization concurrent job ceiling (`1–32`). |
| `FORGIA_IMPL_MAX_CONCURRENT_PER_USER` | `1` | Concurrent job ceiling per user in each organization (`1–16`). |
| `FORGIA_IMPL_WORKER_MEMORY_MB` | `2048` | Per-worker RAM ceiling in MiB. |
| `FORGIA_IMPL_WORKER_CPUS` | `2` | Per-worker CPU limit. |
| `FORGIA_IMPL_WORKER_PIDS` | `256` | Per-worker process/thread limit. |
| `FORGIA_IMPL_WORKER_TMP_MB` | `512` | Per-worker `/tmp` size in MiB. |
| `FORGIA_IMPL_WORKER_FILE_BYTES` | `2147483648` | Maximum size in bytes to which a worker process can grow a regular file. Use a positive integer. |
| `FORGIA_IMPL_MAX_CONCURRENT_PER_PROJECT` | `32` | Concurrent jobs per project within an organization (`1–32`). |
| `FORGIA_IMPL_MAX_OUTSTANDING` | `256` | Queued plus running jobs in the installation (`1–100000`). |
| `FORGIA_IMPL_MAX_OUTSTANDING_PER_ORG` | `64` | Queued plus running jobs per organization (`1–100000`). |
| `FORGIA_IMPL_MAX_OUTSTANDING_PER_PROJECT` | `32` | Queued plus running jobs per project in each organization (`1–100000`). |
| `FORGIA_IMPL_MAX_OUTSTANDING_PER_USER` | `16` | Queued plus running jobs per user in each organization (`1–100000`). |
| `FORGIA_IMPL_MAX_COPY_MB` | `2048` | Logical MiB per workspace copy, across repositories (`1–1048576`). |
| `FORGIA_IMPL_MAX_COPY_ENTRIES` | `250000` | Files and directories per copy across repositories (`1–10000000`). |
| `FORGIA_IMPL_MAX_COPY_DEPTH` | `64` | Maximum relative path depth, with top-level entries at depth 1 (`1–128`). |
| `FORGIA_IMPL_DEFAULT_TIMEOUT_MS` | `3600000` | Default total job timeout (1 min–8 h), overridable per project. |
| `FORGIA_IMPL_STEP_TIMEOUT_MS` | `900000` | Timeout for a single agent step (`supervisor`/`planner`/`coder`/`reviewer`). |
| `FORGIA_IMPL_MAX_REVIEW_CYCLES` | `3` | Default max review/correction cycles (`1–20`), overridable per project. |
| `FORGIA_IMPL_MAX_TOOL_CALLS` | `150` | Max tool calls per agent step across reads, writes, shell commands and role submissions (`0–1000`, `0` disables cap). |
| `FORGIA_IMPL_WORKSPACE_RETENTION_DAYS` | `0` | Workspace retention after publication (`0` = clean on push, `1–3650` days post-push). Unpublished workspaces are never auto-deleted. |
| `FORGIA_IMPL_ARTIFACT_PUSHED_DAYS` | `0` | Encrypted diff/log/session retention after push (`0` = unlimited, `1–3650` days). |
| `FORGIA_IMPL_ARTIFACT_UNPUSHED_DAYS` | `0` | Optional encrypted diff/log/session retention after cancel/failure (`0` = unlimited, `1–3650` days). Never deletes workspaces or DB checkpoints. |
| `FORGIA_IMPL_SCHEDULER_ENABLED` | `true` | Enables the background persistent queue scheduler. |

Use identical admission limits on all application replicas. A new implementation, follow-up or resume must fit all four outstanding limits. If any limit is reached, the request returns HTTP 429. Wait for a job to finish before submitting again. Lowering a limit does not cancel existing work. Jobs keep their place through retries and running cancellations until the worker stops or the lease is recovered. Paused and completed jobs do not count.

### Implementation preparation and recovery

The start API checks capacity before fetching the ticket and again when committing the job. A successful response identifies a durable implementation. It does not guarantee Git access. For safe request replay, send the same optional UUID `requestId` and unchanged input. The key is scoped to the author and project for the life of the implementation. A different payload returns 409. Temporary tokens are excluded. Use Resume to provide new tokens.

While `currentPhase` is `prepare`, the scheduler shows the queue position or the number of repositories cloned in this attempt. Each running job uses one slot and clones its repositories sequentially. The job timeout starts at first assignment and includes cloning. Each Git clone command has a three-minute limit. A lease expires after 90 seconds without renewal. After an interruption the scheduler can retry the same job after five seconds, up to three attempts with the original deadline. An explicit cancellation or Git error requires an authorized resume.

Saved credentials are read at execution. Temporary tokens stay in the receiving process for up to 30 minutes. Jobs with tokens prefer that scheduler for the first 30 seconds. A restart, expiration, or assignment to another replica can require entering the tokens again. In that case open the implementation, supply the missing credentials and choose Resume. Verify credentials and the reference branch for other Git failures. A changed repository identity or ticket link requires a new implementation.

All repositories become usable together. A failed initial preparation starts over on resume. After acceptance, resuming uses the selected workspace. Keep enough space for provisional checkouts as well as accepted versions. The local executor uses a separate resource ID for each attempt under both `impl-workspaces` and `forgia-files/impl-git`. Migration 076 adds the preparation phase, nullable base commits before acceptance and an organization cleanup journal. Existing workspaces keep their paths. Drain existing work and upgrade all application replicas together.

After a database interruption, restore connectivity and let the scheduler reconcile leases. If cleanup is delayed, check volume permissions, free space and the organization's `forgia_preparation_cleanup` rows. The cleanup pass retries retired resources in batches. A committed workspace consumes its journal entry atomically. Preserve both volumes and the database together if the outcome is unclear. Never delete checkout directories manually based on age.

Tool budgets count calls as they begin execution, including failures and final submissions. A follow-up prompt within the same interview turn or implementation step shares the remaining allowance. If a call exceeds the limit, the worker rejects it before execution and fails the turn or step with `tool-limit`. Leave room for the final proposal or report when setting small limits.

### Git patch check

Before handing work to the user, the server runs `git diff --check` between the base commit and the immutable review tree of each repository. Git checks for whitespace errors and conflict markers. This check does not run project commands or establish that a build, scanner or test suite passed. The repository card shows its status. The verification checkpoint records the job, repository, object IDs, patch digest, time, duration and exit code. Raw Git output can contain source code and is discarded.

Use the same mode on all web replicas. In `report` mode a failed check is advisory. In `required` mode only an actual pass permits completion and publication. A disabled check is marked skipped. Unavailable checks, cancellations and timeouts cannot pass. Git has 15 seconds and a 64 KiB output limit per check. A lost lease prevents writing evidence for the next attempt. After enabling enforcement, send a follow-up for any older preview without a passing check. At publication, the server verifies the commit tree and records the final SHA before writing the remote branch.

### Step isolation and upgrades

The web service enforces the copy limits across all repositories in a step, separately for staging and importing the result. Import includes the protected files restored from the previous private version. File sizes are logical bytes, including holes in sparse files. Directory traversal is bounded too. Skipped entries count toward the scan limit, with a second scan allowance for restoring protected files. An oversized copy pauses the implementation. The last accepted workspace remains available. Check the repositories, generated output and configured limits before resuming.

If a step pauses with `workspace-full`, check free bytes, available inodes and filesystem quotas on both `impl-steps` and `impl-workspaces`. Restore capacity before resuming the job. Keep existing workspace generations and their Git metadata intact. This error identifies a storage failure during staging or import. The copy limits alone cannot reserve space for clones or concurrent builds.

Compose sets both soft and hard file size limits for implementation workers, including child processes during builds. A write beyond the limit can fail with `EFBIG` or terminate the process with `SIGXFSZ`. Allow enough room for individual build outputs. The copy limits apply separately. No disk space is reserved and the initial Git clone and total size of files written by a build remain outside this limit. Limit storage on the host and monitor free space on the workspace and scratch volumes.

The web service owns durable `impl-workspaces`, protected Git metadata and encrypted diff files. Compose shares a separate `impl-steps` volume between web (`/var/lib/forgia/impl-steps`) and implementation workers (`/workspaces`). Keep these volumes separate. The coordinator stores session records in `impl-sessions` and has no workspace mount. Workers have no database network, Git credentials, session key or Docker socket. Their supervisor reads the runtime token from a read-only mount.

Each agent step receives a new working copy. A successful coder step produces a separate durable version. Only a valid lease can select that version together with its encrypted diff and checkpoint. Uncommitted files from an interrupted step are discarded. Allow space for the original checkout, accepted version, temporary copies and build outputs. Copies can take time on large projects. Scratch cleanup is retried after interrupted runs. Inspect failed cleanup diagnostics and available disk space.

Compose uses Linux, `/proc/self/fd` and Unix ownership. An installation-wide PostgreSQL sequence assigns a distinct numeric identity starting at 2000 to each step. The supervisor uses UID 1000 and the existing SETUID, SETGID and KILL capabilities. Children use the assigned UID and supplementary group with primary group 1000 and no capabilities. The supervisor grants traversal of only that step's directory. Custom user namespaces must map the assigned IDs. An unmapped ID prevents execution. Never reset the sequence or reuse identities while previous workers or scratch files exist.

Before upgrading, drain the scheduler, stop old workers, and back up the database, keys, `forgia-files`, `impl-workspaces` and `impl-sessions` together. Upgrade all services together. Migrations 063–065 add the identity sequence, version references and a scratch cleanup queue. Migration 066 binds queued work to the client and AI connection identities and revisions available at migration time. A later change of access or selected connection can pause execution. Check project access, MFA, repository identity and provider settings before resuming. Older checkouts and diffs retain their original paths until replaced. Older application versions cannot read new version references. For rollback after accepting new work, preserve the current volumes and restore a matching backup in isolation for reconciliation before resuming. Never retry a pending external push automatically.

The implementation worker image builds a small Linux child subreaper in a separate stage. Only its executable is copied into the worker. Allow one extra PID per active step. The launcher waits for the agent and its adopted descendants, including detached commands. A background service left running at the end of a build can cause the worker to retire. Have the build stop its own background services before it finishes.

The supervisor also checks procfs for the assigned UID. A surviving process, an inconclusive check, a signal terminating the launcher during cancellation or the expiry of the timeout grace period makes the worker exit. Compose tears down the private PID namespace and restarts the service. Keep the worker's private PID namespace, init and restart policy. Never use host PID mode. A restart can interrupt delivery and briefly reduce capacity. A failed step may require an explicit resume.

The implementation worker requires a read-only root filesystem, `ipc: none` and a size-limited tmpfs at `/tmp` owned by UID 1000 with mode 0711. Only the supervisor can create entries there. Each step receives its own `HOME` and `TMPDIR`. Tools that write directly to `/tmp`, `/var/tmp` or `/dev/shm` must use `TMPDIR` or a path inside the assigned workspace instead. The supervisor uses the step identity to empty the temporary directory and retires the worker if cleanup fails. Update the image and Compose configuration together.

Implementation workers communicate with their coordinator on the internal `impl-control` network. Outbound connections for providers and builds use `impl-egress`. Keep workers off the web, interview and database networks when applying Compose overrides. Allow space for two additional Docker networks.

Workers still share network access with other implementation workers. Network separation does not filter outbound destinations or block services reachable through the host. Steps share a worker container and tmpfs capacity. Keep untrusted builds on a dedicated host until process, resource and network isolation have also been validated.

### Implementation file exclusions

The server combines the built-in, installation, organization and repository rules with the root `.forgiaignore` from the synchronized checkout and the implementation clone. It omits matching paths and the root policy file when preparing each step, including shell commands, builds and tests. When importing coder output, the server discards newly excluded outputs and restores protected originals from the previous private version. A conflicting replacement of a required parent directory prevents acceptance.

A newly required rule missing from the saved policy blocks execution and publication. Start a new implementation to capture the new policy. Removing a rule does not relax an existing snapshot. This does not erase historical messages, artifacts or provider requests.

There is no separate build-only mount or injection of runtime secrets into project commands. A build requiring excluded inputs can fail. The filter applies to repository paths. It cannot detect copies of sensitive content in allowed files, tickets, knowledge entries, network responses or tool output. Protect the durable checkout and backups as sensitive data.

### Reviewing and publishing implementation changes

When a reviewer runs, the server verifies the private Git tree and encrypted patch before dispatch. It rechecks the durable version and the reconstructed reviewer copy before recording a verdict. The checkpoint stores the base commit, tree and patch digest per pending repository. A new execution clears the current verdict and retains review history. A mismatch pauses review. The reviewer can inspect permitted files and receives a bounded summary. This evidence identifies the snapshot and cannot establish completeness of the review or successful execution of build commands.

The full patch and its Git tree are captured together. Approving a push checks the encrypted patch and the current tree of every pending repository before sending any changes. The commit uses the reviewed tree and original base, with the message chosen at confirmation. An unchanged repository uses the original base commit. The file summary lists up to 500 entries. The patch covers all changed paths, including both sides of renames.

Publishing is blocked for missing or stale review data, changes to excluded paths, binary content, unsupported modes, invalid text or patches over 2 MiB per repository. Send a follow-up to refresh the review after correcting the cause. Existing unpublished workspaces from earlier versions also require a new review. Preserve both the working copies and their separate Git metadata when backing up.

The destination is bound to the original repository link, project, organization, source branch and registered URL identity. Rotating a token on the same link preserves that binding. Changing the source or reconnecting requires a new implementation. Migration 062 can recover a historical binding only if the stored repository revision and branch still match. If it cannot, retain the original workspace for manual review. For a pending push, check the original remote and commit before any reconciliation. Do not retry an uncertain publication automatically.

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

For standalone runtime tests or an explicitly custom launcher, the code also accepts these internal variables. They are not operator settings for the distributed Compose deployment and are not forwarded by the shipped `compose.yaml`:

| Variable | Default | Scope |
| --- | --- | --- |
| `FORGIA_PI_CONCURRENCY` | `2` | Coordinator fallback for the concurrency limit when `FORGIA_AI_WORKERS` is not set. `FORGIA_AI_WORKERS` takes precedence in Compose. |
| `FORGIA_WORKER_PORT` | `4320` | HTTP port of a standalone `worker-server`. |
| `FORGIA_SKILLS_DIR` | `/app/skills` | Root directory from which the worker loads the shipped `intervista-ticket` skill. |
| `FORGIA_PI_FIXTURE` | unset | Test-only synthetic provider/session mode. Set to `1` only in isolated tests; do not enable it in production. |

## Gateway configuration laboratory

Use `node scripts/test-integration.mjs --gateway` in a disposable checkout with Node from .nvmrc, Chromium, Docker and test dependencies. For a second run with Traefik TCP passthrough, make the traefik:v3.8 image available locally and set `FORGIA_TEST_EDGE=1`. The test publishes only random loopback ports. Only synthetic sensor credentials are accepted. Existing application connections continue to use their existing storage. The production Compose deployment does not enable this experiment.

The Web service may read `FORGIA_GATEWAY_DIRECTORY`, a read-only JSON file containing the public registration root and current signed grants. Keep the registrar, node identity files, custody database and recovery keys outside Web. Distribute the pinned public directory to the trusted browser bundle independently. A missing grant disables the domain. The test uses a single Web replica and in-memory delivery with an eight-second deadline.

The node image also contains `gateway/forgia-gateway.ts` (use Node as its entrypoint in the lab). Each domain requires private state and a distinct keys directory. Never share those paths with a runner, another tenant or an agent. The Gateway opens outbound HTTPS to `/v1/gateway` on the node listener. Use TCP TLS passthrough on 443 to internal 4343 for external access. An HTTP proxy terminating TLS cannot forward the original peer certificate as a trusted identity header. No inbound port is required at the Gateway.
