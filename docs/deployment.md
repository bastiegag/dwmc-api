# Production Deployment

## Status

This repository is local-first. It does not define a production host, container
image, deployment workflow, hosted database, remote migration process, or
production secrets. GitHub Actions validates code and runs isolated tests; it
does not deploy the API. No production requirement below should be read as
already implemented or verified.

The package is currently private and declares version `0.1.0`. A planned
`v1.0.0-beta.1` release does not by itself configure a deployment or make the
backend production-ready.

## Runtime contract

The service uses Node.js 24 and starts with `npm start` after `npm run build`.
The production build runs Prisma client generation before TypeScript
compilation. Preserve the generated client in the runtime artifact; it is
written to the Git-ignored `src/generated/prisma/` directory.

The runtime requires:

| Variable            | Requirement                                                                                                     |
| ------------------- | --------------------------------------------------------------------------------------------------------------- |
| `APP_ORIGIN`        | Exact browser origin allowed by CORS, including scheme and port where applicable.                               |
| `DATABASE_URL`      | PostgreSQL connection string for the application database. Keep credentials secret and restrict network access. |
| `SUPABASE_URL`      | Supabase Auth project URL.                                                                                      |
| `SUPABASE_ANON_KEY` | Supabase publishable anon key; do not substitute a service-role key.                                            |
| `NODE_ENV`          | Defaults to `development`; explicitly set `production` in deployment.                                           |
| `PORT`              | Defaults to `3000`; set to the port provided by the selected runtime when required.                             |

The application binds to `0.0.0.0`. The deployment edge must provide HTTPS,
appropriate ingress restrictions, and the exact `APP_ORIGIN` configuration.
`GET /health` is a process liveness response. `GET /ready` checks PostgreSQL
connectivity and returns `503` when it is unavailable; both routes are public.

## Database and migrations

The committed migration history contains:

1. `20260702000000_initial`
2. `20261211120000_add_protected_default_account`

The consolidated initial migration is intended for a fresh local database; it
is not a production upgrade path or a way to baseline an existing database.
`npm run db:migrate` invokes `prisma migrate dev` and is for local development
only. Do not use it, `prisma db push`, or `prisma migrate reset` against a
production or unidentified database.

No remote migration job or credential separation is configured. Before
deployment, design and review a forward-only migration/baselining strategy for
the actual database state. Run production migrations as an explicit,
controlled operation using a migration-capable credential separate from the
least-privilege runtime credential. Verify rollback and recovery behavior
without assuming schema rollback is safe.

## Security and operations checklist

Before production exposure, the deployment owner must verify and document:

- TLS and HTTPS redirects at the public edge; trusted proxy and forwarded
  header behavior.
- Exact CORS/browser origin and allowed ingress; no broad wildcard origins.
- Secret provisioning and rotation for Supabase and database credentials.
- Private/encrypted PostgreSQL connectivity, least-privilege runtime grants,
  and separately managed migration credentials.
- A reviewed production migration and recovery procedure; no use of local
  reset/push/dev migration commands against production.
- Rate limiting and abuse controls at the edge.
- Automated backups and a successfully tested restore procedure.
- Health/readiness monitoring, alert ownership, and incident response.
- Log access, redaction, retention, and deletion policy; avoid tokens and
  financial payloads in logs.
- Supabase public Signup restrictions for the intended beta audience. The
  frontend Signup feature flag is not an authorization boundary.
- Secure response headers, frontend/source-map exposure, and absence of
  development tools or Storybook assets from public artifacts.
- Rollback ownership, compatibility with deployed schema, and an incident
  communication plan.

Track the production deployment security checklist in
[issue #2](https://github.com/bastiegag/dwmc-api/issues/2), recreated from
[legacy issue #62](https://github.com/bastiegag/dwmc-api-legacy/issues/62),
remains open;
do not infer completion from this document or from issue status.

## Dependency release gate

The [security model](security.md) records the High Effect advisory in the
Prisma dependency chain and the evidence/limitations from the security audit.
A local packaging test generated and built the application before installing
with `npm ci --omit=dev --omit=optional`. That mode retained the compiled
generated Prisma Client and PostgreSQL adapter, excluded `prisma`,
`@prisma/config`, and Effect, and passed `/health` and `/ready` against the
isolated local `dwmc_api_test` database. In contrast, a standard
`npm ci --omit=dev` still installs the optional `prisma@*` peer declared by
`@prisma/client@7.10.1`, bringing in the CLI/config/Effect chain and reporting
the advisory. Omitting optional dependencies as well excludes that peer. This
validates a possible packaging boundary only; no production host or deployment
artifact is configured or verified here, and the advisory remains in the
default dependency graph.

Before adopting this packaging boundary, verify the selected host's build and
runtime install behavior, inclusion of the generated client, absence of the
CLI dependency chain in the final artifact, and health/readiness against its
runtime database. Keep schema migrations in a separate trusted, CLI-capable
operation with the required migration credentials. Track the unresolved
advisory in [issue #1](https://github.com/bastiegag/dwmc-api/issues/1) and do
not treat this local experiment as remediation or formal risk acceptance.
