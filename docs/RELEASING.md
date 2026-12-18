# Development and Releases

This repository is a local-first V1. There is no staging or production deployment
pipeline, hosted application database, or automated remote migration workflow.

Local setup and daily development commands are documented in
[Development](development.md). Testing and CI commands are documented in
[Testing](testing.md).

## Release status

`package.json` currently declares this package as private at version `0.1.0`.
The planned name `v1.0.0-beta.1` is not a configured publish or deployment
target. The repository has no release/tag workflow, package publication job,
container build, or hosting-provider configuration. Do not treat a successful
CI build as a production release.

## Quality gate

GitHub Actions runs formatting, linting, typechecking, Vitest, the TypeScript
build, and a separate PostgreSQL integration job on pull requests and pushes to
`main`. It does not require a live database, Supabase account, deployment
credentials, or production secrets.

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

## Database Changes

Prisma owns the local PostgreSQL schema. Edit `prisma/schema.prisma`, run
`npm run db:migrate` to create and apply a development migration, regenerate the
client with `npm run db:generate`, and commit both the schema change and migration.
Committed migrations are not applied automatically by CI.

See [Database](database.md) and [Production Deployment](deployment.md) before
planning any migration to a persistent database. `npm run db:migrate` is a
local development command.
