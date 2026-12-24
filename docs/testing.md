# Backend Testing

## Stack and Setup

Vitest runs the backend tests. Tests live under `src/tests/` and use `src/tests/setup.ts`. Prisma and Supabase are mocked with `vi.mock()`, so the normal suite does not need a running database or real Supabase credentials. Prisma Client generation runs before typechecking and unit tests; it requires a `DATABASE_URL` value for CLI configuration but does not connect to PostgreSQL. The CI quality job supplies a non-connectable URL for this purpose.

The separate `src/integration-tests/` suite uses a real PostgreSQL database
with committed Prisma migrations. It requires `NODE_ENV=test`, the exact
database name `dwmc_api_test`, the `DWMC_INTEGRATION_TEST=1` safety flag, and a
local PostgreSQL host. Run it with all safety variables explicitly set:

```bash
NODE_ENV=test \
DWMC_INTEGRATION_TEST=1 \
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/dwmc_api_test?schema=public \
npm run test:integration
```

The runner creates the database when missing, applies migrations, and then
runs the suite. It validates the integration safety settings before generating
the client or opening an administrative connection. The explicit test
`DATABASE_URL` takes precedence over `.env`, and is never replaced with the
development URL. The configured role needs
`CREATEDB` permission for first-time initialization; otherwise create the
dedicated database manually. Cleanup is guarded by the same safety checks and
never targets the development database. Missing authorization is rejected
before database initialization. The suite never uses Supabase. CI
provisions a separate PostgreSQL service and runs the same guarded command.
Integration tests clear application rows only within the explicitly selected
`dwmc_api_test` database. Do not keep valuable data in that database, and never
point the command at the development database or an unidentified/production
server.

### Failed integration migration recovery

The runner does not reset or drop databases. If migration deployment fails,
verify the local PostgreSQL host and port, confirm the exact target is
`dwmc_api_test`, inspect its migration history and application-table contents,
check for active connections, and preserve any data that must be retained. Do
not mark a failed migration as applied or edit committed migration files.

Only after confirming the database is exclusively for integration tests, and
receiving explicit authorization to discard its contents, drop and recreate
that database. Set `PGADMIN` and `PGOWNER` to the verified local roles first:

```bash
dropdb --if-exists --host localhost --port 5432 --username "$PGADMIN" dwmc_api_test
createdb --host localhost --port 5432 --username "$PGADMIN" --owner "$PGOWNER" dwmc_api_test
```

Then set `NODE_ENV=test`, `DWMC_INTEGRATION_TEST=1`, and a local
`DATABASE_URL` targeting exactly `dwmc_api_test`, and run
`npm run test:integration`. It deploys committed migrations before executing
the suite. Never target `dwmc_api` or a production database for recovery.

## Test Priorities

Prioritize:

- authentication and unauthorized requests
- ownership and cross-user isolation
- Zod validation and error envelopes
- permanent deletion and its domain safeguards
- month boundaries and date filters
- transaction type rules
- account balance calculations
- budget expense aggregation
- monthly summary totals and limits
- transaction overview filter parity, all-match aggregation, daily reconciliation, and category breakdown
- status codes and response shapes

Tests should exercise the HTTP application boundary where practical rather than coupling only to private implementation details.

The default Vitest suite mocks Prisma and Supabase; it validates request
handling and service behavior without connecting to external services. The
PostgreSQL suite verifies real persistence and migrations but does not exercise
the hosted Supabase project or a production deployment.

## Commands

```bash
npm run test
npm run test:integration
npm run test:watch
npm run test:coverage
npm run typecheck
npm run lint
npm run build
npm run validate
```

`npm run validate` runs formatting, lint, typecheck, the default test suite,
and build. It does not run coverage or PostgreSQL integration tests; invoke
those separately when the change warrants them.

A test requiring a live database or real token must document that requirement explicitly and must not silently become part of the mocked default suite. Financial integration tests use PostgreSQL `Decimal(12,2)` values and assert user ownership, permanent deletion behavior, month boundaries, balances, and budget aggregation.

The PostgreSQL suite also verifies concurrent default-account provisioning,
existing-name collisions, protected deletion, and financial transaction
behavior on the default account. Its migration regression test executes the
committed default-account backfill against legacy account rows in an isolated
schema, checking that existing values and references remain untouched and that
new IDs and names avoid collisions.

Migration workflow unit tests exercise environment/branch/SHA configuration,
verified TLS and database identity checks, pending SQL allowlisting,
failed/divergent histories, no-op applied histories, sanitized reports, and
execution/post-execution verification with synthetic fixtures. The guarded
PostgreSQL suite performs read-only identity and migration-history inspection
against only `dwmc_api_test`. These checks do not use hosted credentials or
establish live staging/production safety; the workflow's full dependency audit
currently blocks its credential-bearing job.

The HTTP cross-user isolation regression uses the same guarded PostgreSQL
database and deterministic two-user token fixtures. It exercises the Hono
application boundary with real persistence; it does not contact Supabase or a
deployed API. The staging procedure and its manual limitations are documented
in [Staging Cross-User Isolation Verification](staging-cross-user-isolation.md).

The transaction overview HTTP tests cover strict query validation,
authentication, ownership, search and account-filter semantics, integer-cent
aggregation beyond the history page size, zero-filled leap-month days, and
category metadata. PostgreSQL integration tests verify exact aggregate totals,
filter parity with paginated Transaction History, renamed default-category
metadata, transaction create/edit/delete visibility, cross-user isolation,
deleted-account references, and independence from manual balance edits.

The `Native production build` job runs `npm run build:render` with Node.js 24.
It verifies the clean production-only install, Prisma generation, TypeScript
output, blocking production audit, and absence of `effect`, `mysql2`, `prisma`,
and `@prisma/config` from the runtime dependency tree. This is a local/build
artifact check, not proof of a deployed Render staging runtime.

Rate-limit tests use an injected clock and isolated limiter instances to
verify exact limits, fixed-window resets, bounded eviction, concurrent
consumption, authenticated-user isolation, and resistance to spoofed
forwarding headers. HTTP tests also keep health and readiness probes
unrestricted and verify the standard 429 response headers and error envelope.
Do not run load tests or aggressive rate-limit probes against staging; use a
small controlled request set with synthetic accounts and document deployed
results separately from local tests.

## Branch CI and required status checks

The single workflow in `.github/workflows/ci.yml` runs for pull requests
targeting `staging` or `main`, and on pushes to both branches. Push runs
provide post-merge validation. The workflow retains its existing `quality`
and `integration` jobs and does not deploy.

The active strict branch rulesets for `staging` and `main` require these
existing status-check contexts:

- `Lint, typecheck, test and build`
- `PostgreSQL integration tests`

The `Native production build` job must remain enabled and should be retained
as a required check when the maintainer updates the rulesets for the native
deployment.

The `Deploy Render` workflow is not a CI required check. Its automatic
staging path runs only after a successful post-merge `CI` push run and remains
disabled until `RENDER_GHA_DEPLOY_ENABLED=true` is configured during the
provider cutover. Manual staging and production dispatches verify the exact
revision and required CI jobs before deployment. Pull-request workflows never
receive Render credentials.

Deployment orchestration tests in
[`scripts/render-deploy.test.mjs`](../scripts/render-deploy.test.mjs) and
[`scripts/verify-ci-run.test.mjs`](../scripts/verify-ci-run.test.mjs) use
synthetic mocked API responses. They cover successful deployments, failed
deployments, bounded timeouts, commit mismatches, transient API failures,
smoke-test failures, missing configuration, stale revisions, pull-request
runs, failed required jobs, and production branch restrictions. They do not
prove access to Render or a deployed service.

The obsolete `Scan final production image` context must be removed from the
required status checks for both `staging` and `main`. This change does not
modify remote rulesets. A maintainer must remove only that context and retain
the quality, integration, native-build, and unrelated branch protections.

Keep the job names stable unless both branch rulesets are deliberately
updated. Workflow concurrency is isolated by workflow and pull-request number
(or branch ref for pushes), so a run on `staging` cannot cancel a run on
`main`. Newer runs may cancel superseded runs for the same pull request or
branch.
