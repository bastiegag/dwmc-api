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
The planned name `v1.0.0-beta.1` is not a configured publish or deployment
target. The repository has no release/tag workflow, package publication job, or
configured Render service/deployment workflow. A production image is defined
and locally validated, but no hosting deployment is configured. Do not treat
a successful CI build as a production release.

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

The final-image vulnerability gate and its time-bounded exception process are
documented in [Production Image Security Scanning](image-security-scanning.md).
Review the retained Trivy report and immutable image identity for the exact
release candidate. Because no Render deployment workflow currently exists,
release approval must also record how the deployed image digest will be matched
to the scanned artifact.

## Database Changes

Prisma owns the local PostgreSQL schema. Edit `prisma/schema.prisma`, run
`npm run db:migrate` to create and apply a development migration, regenerate the
client with `npm run db:generate`, and commit both the schema change and migration.
Committed migrations are not applied automatically by CI.

See [Database](database.md) and [Production Deployment](deployment.md) before
planning any migration to a persistent database. `npm run db:migrate` is a
local development command.
