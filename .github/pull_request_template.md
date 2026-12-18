## Summary

<!-- Describe what this PR changes and why. One logical, surgical change per PR. -->

## Type of change

- [ ] Bug fix (requires a regression test below)
- [ ] Feature (discussed beforehand)
- [ ] Documentation / tests / CI

## Regression & Scope Verification

- [ ] `npm run check` passes locally
- [ ] Regression test added/updated (fails before the fix, passes after) or behavior tests updated
- [ ] Inspected `git diff --stat`: strictly within scope, no unrelated edits or stray comments
- [ ] Existing files under `server/database/migrations/` were NOT modified (append-only)
- [ ] Updated `tests/fixtures/authz-matrix.json` and `authz-runtime-matrix.json` if API routes changed
- [ ] Updated `.env.example` / `CONFIGURATION.md` if environment variables changed
- [ ] Ran `npm run release:preflight` (`build`, `test:integration`, `test:pool`) if container, DB, auth, or runtime files changed
