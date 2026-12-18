# Contributing to ForgIA

Thank you for your interest in contributing to ForgIA! Alignment, clarity, and maintainability matter more than contribution volume.

## Expectations

- **Global production discipline (zero-regression standard):** ForgIA is built as a mission-critical enterprise product used by thousands of organizations. Every change must be **surgical**: modify only the files strictly required for the task, avoid unrelated edits, and inspect `git diff --stat` and `git diff` before opening a PR or releasing.
- **One pull request = one logical change.** Do not combine unrelated refactors, formatting passes, or drive-by cleanup with a bug fix or feature.
- **Discuss larger changes first.** Open an issue or discussion before submitting new features, UI/UX changes, architectural refactors, database migrations, or changes to default behavior.
- **AI-assisted contributions:** AI tools are welcome only when you verify every changed line, keep edits strictly within scope, include regression tests for bug fixes, and pass every local gate below. Unscoped, noisy, or unverified pull requests will be closed.
- **Keep external resources safe:** ForgIA never deletes resources on external Git or ticketing providers. Preserve this invariant across all integrations.

## Local Setup

1. Install the exact Node.js version specified in [.nvmrc](.nvmrc), plus Docker and Docker Compose.
2. Install dependencies and local Git safety hooks:
   ```sh
   npm ci
   npm --prefix runtime ci --ignore-scripts
   npm run hooks:install
   ```
3. For running the full stack locally, copy [.env.example](.env.example) to `.env` (or generate local development secrets with `npm run configure`) and follow [CONFIGURATION.md](CONFIGURATION.md).

## Verification

Run the fast verification suite before opening a pull request:

```sh
npm run check
```

This runs formatting checks, `nuxt typecheck`, unused code and cycle analysis (`knip`), AST architecture and Design System guards, guard tests, unit tests, and runtime unit/type checks.

For full-stack, container, or pre-release certification, run the complete release preflight:

```sh
npm run release:preflight
```

(`check`, `build`, `test:integration`, and `test:pool`). `test:integration` and `test:pool` use isolated Docker Compose projects and synthetic fixtures only. Never test against live production data or real external accounts.

## Testing & Guard Rules

- **Test outer boundaries:** verify HTTP endpoints, persisted database behavior, Zod contracts, and browser flows. Do not add new tests under `tests/unit/` or `tests/integration/` that read source files under `app/`, `server/`, or `shared/` (`tests/guards/test-hygiene.test.mjs` enforces `tests/fixtures/stack-coupled-tests.txt` as a shrinking-only ratchet).
- **Authorization matrix:** every new route under `server/api/` must be registered in `tests/fixtures/authz-matrix.json`, and multi-role expectations (`anonymous`, `stale` without MFA, `member`, `admin`) should be covered in `tests/fixtures/authz-runtime-matrix.json` or the domain API integration suite.
- **Golden snapshots:** if a change intentionally alters deterministic transformation outputs covered by `tests/unit/golden-snapshots.test.ts`, regenerate with `UPDATE_GOLDEN_SNAPSHOTS=1` and inspect the diff carefully.
- **Workflow hygiene:** any GitHub Actions workflow change must keep top-level `permissions: {}`, `persist-credentials: false`, and actions pinned to 40-character commit SHAs.

## Database Migrations

- SQL migrations in `server/database/migrations/` are strictly **append-only**. Never edit an already-applied migration.
- Every new migration must be numbered sequentially and explicitly classified (`company` vs `installation`) in `configureOrganizationMigrations()`.

## Pull Request Checklist

- Follow Conventional Commits style for the PR title (e.g. `fix(interviews): handle empty draft`, `feat(ticketing): ...`).
- Add focused tests for new behavior or bug fixes in `tests/unit/`, `tests/guards/`, or `tests/integration/`.
- Update [CONFIGURATION.md](CONFIGURATION.md) and [.env.example](.env.example) if you add or change environment variables.
