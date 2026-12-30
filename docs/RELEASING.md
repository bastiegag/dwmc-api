# Development and Releases

`staging` is the GitHub default branch and is used for integration; `main` is
the stable production branch. Their intended deployment roles and the current
infrastructure status are documented in [Deployment](deployment.md).

Local setup and daily development commands are documented in
[Development](development.md). Testing and CI commands are documented in
[Testing](testing.md).

## Branch and pull request flow

Follow the branch naming, target, merge, hotfix synchronization, and permanent
branch rules in [Development](development.md#branch-workflow). CI runs the
quality and PostgreSQL integration jobs for pull requests to either permanent
branch and on pushes to both branches. The branch rulesets continue to require
`Lint, typecheck, test and build` and `PostgreSQL integration tests`.

CI is validation only. Merging to `main` does not publish or deploy the
application. See [Deployment](deployment.md) for the intended release flow,
the current infrastructure status, and migration/rollback requirements.

## Release status

`package.json` currently declares this package as private at version `0.1.0`.
The example name `v1.0.0-beta.1` is not a configured publish or deployment
target. A manually triggered, read-only release preview is implemented in
[`.github/workflows/release-preview.yml`](../.github/workflows/release-preview.yml)
and [`scripts/release-preview.mjs`](../scripts/release-preview.mjs). It does
not create tags or releases, publish packages, dispatch migrations or
deployments, or establish release success. There is no release/tag automation
or package publication job. The Render deployment workflow can orchestrate
configured services, but GitHub Environments and Render credentials remain
deployment-owner configuration.

## Read-only release preflight

The preview workflow is manually dispatched from `staging` with a SemVer
version, a full source commit SHA, and optionally the ID of a staging
migration-workflow run. It has read-only GitHub permissions, uses no production
Environment or provider/database secret, and makes only GitHub API `GET`
requests. It validates that the selected SHA is the exact current `main` tip
with a successful push-triggered `CI` run and all required jobs, that the
version exactly matches `package.json` at that SHA, and that the proposed
`v`-prefixed tag does not already exist. Release notes are generated from the
verified first-parent history and checked prior SemVer tag; a first release
uses the repository's actual initial commit rather than inventing a previous
tag. It rejects a candidate version that is not greater than the latest prior
release tag.

Establish the version and source revision through a reviewed pull request from
`staging` to `main`: the PR should contain the intentional `package.json`
version change and pass its required CI checks. The reviewed merge commit on
`main` is a new revision and may differ from the staging head and PR head. After
merge, use the exact current `main` merge SHA, not the staging SHA or a PR
validation SHA, for the preview. CI must have passed on that exact merge SHA.
The package version at that merge SHA must match the requested version. A
successful `main` build alone is not evidence that staging was accepted.

If supplied, the staging migration run ID is only a selector. The preview
checks the real run's workflow path, manual event, staging branch, exact
source attestation, successful jobs, and ancestry in the selected `main`
revision. The audit-blocked negative run
[#51658616162](https://github.com/bastiegag/dwmc-api/actions/runs/51658616162)
is not migration evidence: its audit failed before database credentials were
used and no migration ran. No successful hosted staging migration, Supabase
TLS, migration history, or production database readiness has been verified.

The Actions summary separates the source SHA and version, validation evidence,
proposed release notes, missing prerequisites, and final eligibility. A
generated preview is never presented as a successful release. Production
eligibility intentionally remains blocked while issues
[#1](https://github.com/bastiegag/dwmc-api/issues/1),
[#2](https://github.com/bastiegag/dwmc-api/issues/2), or
[#23](https://github.com/bastiegag/dwmc-api/issues/23) remain unresolved, and
also until the production controls and deployed verification below are
completed. Closing an issue alone does not prove its technical acceptance
criteria.

### Production release work still required

Before any production release, complete and review all of the following:

- Provision and protect a branch-restricted GitHub `production` Environment,
  with required independent approval and no self-review; isolate production
  Render, Supabase Auth, database, and credentials from staging.
- Record staging application acceptance against the actual deployed staging
  revision, with synthetic-account smoke-test results. A green `main` build or
  a successful migration run does not establish staging application acceptance.
- Resolve the dependency and migration blockers. For the empty production
  database, follow the review-only [first-time initialization
  runbook](production-database-initialization.md); it is not execution
  authorization. Obtain a successful, sanitized production migration report
  for the exact compatible schema revision, including verified TLS/database
  identity, before/after migration status, applied identifiers, backup/restore
  prerequisites, and a reviewed recovery owner/procedure. Migrations must
  remain separate from application deployment.
- Ensure every production deployment path, including direct manual dispatch,
  enforces the same release prerequisites. The existing manual
  [`deploy-render.yml`](../.github/workflows/deploy-render.yml) production
  dispatch currently validates CI/current `main` and provider deployment
  details, but does **not** enforce the preview, issue blockers, staging
  acceptance, or migration prerequisites. This preview does not gate or
  protect that independent path; it is a known release blocker, not a
  production safeguard.
- For the approved production Render deploy, verify the exact requested and
  deployed commit SHA and deployment ID; require `/health` and `/ready` to
  pass, and review authentication, core API behavior, logs, and monitoring.
- Serialize production deployment operations. Reconcile ambiguous provider
  create outcomes against the actual deployment before retrying; never blindly
  repeat a potentially accepted request.
- Define rollback and recovery ownership. Roll back application code only
  after compatibility review; do not assume a database migration can be
  reversed or automatically roll back SQL.
- Publish the `v`-prefixed tag and GitHub Release notes only at the reviewed
  release point, after production prerequisites and deployment acceptance are
  satisfied. A preview creates neither.

The native production build is validated before deployment; do not treat a
successful build, a preview, or closed issue statuses by themselves as a
production release.

## Quality gate

GitHub Actions runs formatting, linting, typechecking, Vitest, the TypeScript
build, and a separate PostgreSQL integration job on pull requests targeting
`staging` and `main`, and on pushes to both branches. It does not require a
live Supabase account, deployment credentials, or production secrets. The
quality job uses a non-connectable database URL for Prisma generation; the
integration job uses an isolated PostgreSQL service.

Before any public release or deployment, review the open dependency risk in
[Security Model](security.md), complete the provider-neutral requirements in
[Production Deployment](deployment.md), and confirm the exact artifact,
version, and audience with the project owner. Current open issue
[#1](https://github.com/bastiegag/dwmc-api/issues/1) tracks the Effect
advisory (recreated from
[legacy #60](https://github.com/bastiegag/dwmc-api-legacy/issues/60)); open
issue [#2](https://github.com/bastiegag/dwmc-api/issues/2) tracks production
deployment security requirements (recreated from
[legacy #62](https://github.com/bastiegag/dwmc-api-legacy/issues/62)). Issue
status alone is not proof that either technical requirement is resolved.

Hosted database changes use the separate manual workflow documented in
[Database](database.md#controlled-hosted-migration-workflow). Do not couple
migrations to the Render deployment or the controlled production release
process tracked by
[issue #24](https://github.com/bastiegag/dwmc-api/issues/24) until migration
acceptance, credentials, approvals, backups, and failure recovery are reviewed.
The current migration dependency audit and existing baseline migrations prevent
hosted execution; successful CI is not evidence that a database migration ran.

The native Render build performs the blocking production dependency audit and
runtime dependency-isolation checks. Container image scanning and its
time-bounded exception process are retired because production no longer uses a
Docker image. Render deployment review must record the exact commit, protected
environment, deployment ID, and post-deployment smoke-test evidence. Production
deployment is an explicit workflow dispatch from `main`; database migrations
remain a separate controlled operation.

## Database Changes

Prisma owns the local PostgreSQL schema. Edit `prisma/schema.prisma`, run
`npm run db:migrate` to create and apply a development migration, regenerate the
client with `npm run db:generate`, and commit both the schema change and migration.
Committed migrations are not applied automatically by CI.

See [Database](database.md) and [Production Deployment](deployment.md) before
planning any migration to a persistent database. `npm run db:migrate` is a
local development command.
