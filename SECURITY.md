# Security Policy

## Supported Versions

| Version          | Supported | Status                              |
| ---------------- | --------- | ----------------------------------- |
| `0.1.x` (`main`) | Yes       | Active development & security fixes |

## Reporting a Vulnerability

**Do not** open a public GitHub issue for security vulnerabilities.

Use GitHub Private Vulnerability Reporting on this repository (Security → Advisories → Report a vulnerability) and include:

- A clear description of the issue and the security boundary crossed.
- Steps to reproduce or a minimal proof of concept.
- Potential impact and required privilege level.

## Threat Model and Scope

Severity depends on which privilege boundary an issue crosses.

### Roles and Privileges

- **Unauthenticated visitor:** can access `/api/health`, sign-in/recovery/invitation preview endpoints, and OAuth callbacks.
- **Authenticated user without MFA (`mfaVerified = false`):** cannot access organization data or protected APIs until two-factor authentication is completed.
- **Project Participant / Member:** read and collaborative interview access strictly scoped to assigned projects within authorized organizations. Cannot manage organization settings, credentials, or users.
- **Project Admin:** manages repositories, ticketing connections, and project members for assigned projects only.
- **Company (Organization) Admin:** manages users, invitations, roles, clients, projects, organization SMTP, and organization audit/diagnostics inside their organization.
- **Installation Admin:** full administrative control across the ForgIA installation and all organizations. Already controls installation-level configuration and AI runtime preview access.

### In Scope

- Unauthenticated access to protected endpoints or cross-organization data leaks.
- Privilege escalation across the five fixed roles (for example, bypassing project/client scoping or MFA enforcement).
- Exposure of secrets, OAuth tokens, recovery codes, or raw credentials in SSR payloads, API responses, browser storage, logs, or audit/diagnostic entries.
- Path traversal, unsafe archive extraction, SSRF, or command injection in repository sync, attachment handling, or runtime workers.
- Missing CSRF/Origin protection or replay of single-use tokens (invitations, account recovery, MFA backup codes).

### Intended Behavior (Not a Vulnerability)

- **Installation Admin privileges:** Installation Admins are trusted operators of the instance. Findings that require Installation Admin access to affect the instance do not cross a trust boundary.
- **Worker container sharing within `ai-worker`:** In the default Docker Compose setup, `ai-worker` runs with a read-only root filesystem, `cap_drop: ALL`, `no-new-privileges`, `pids_limit`, and no Docker socket, spawning one child process per turn with read-only repository tools (no shell tool). Concurrent or sequential turns inside the same worker pool do not claim VM-level isolation against arbitrary code execution.
- **Sanitized client errors vs operator diagnostics:** API errors intentionally return allowlisted, localized messages to the browser while keeping sanitized technical details in operator logs and encrypted installation diagnostics.
- **Automated scanner noise:** Reports consisting solely of scanner output without a reproducible attack path or security boundary impact will be closed.
