# Changelog

All notable changes to ForgIA are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Queued implementation preparation with repository progress, idempotent start requests, temporary credential recovery and isolated cleanup for interrupted attempts. See [configuration and upgrades](CONFIGURATION.md#implementation-preparation-and-recovery).

- Public toolchain configuration (`.nvmrc`, `.prettierignore`, `knip.json`), `.editorconfig`, `CONTRIBUTING.md`, `SECURITY.md`, issue/PR templates, and Dependabot configuration.
- Public CI workflows (`.github/workflows/quality.yml` and `pr-hygiene.yml`) with pinned GitHub Action SHAs.
- Structured test suite under `tests/` (`guards/`, `unit/`, `support/`, `fixtures/`, `compose/`, `integration/`) and `runtime/tests/`.
- Architectural guard tests for API authorization coverage (`authz-matrix.test.mjs`) and environment/migration consistency (`env-and-migrations.test.mjs`).

## [0.1.0] - 2026-12-12

### Added

- Initial public release of ForgIA workspace: multi-organization isolation, fixed-role access control with mandatory MFA, Git repository snapshot sync, ticketing integrations (Redmine, GitLab, GitHub, Jira Cloud OAuth), personal AI accounts, and isolated Docker Compose Pi worker pool.
