# Development

## Prerequisites

- Node.js 24.x
- npm
- Docker and Docker Compose
- A Supabase project with Auth enabled

## Local workflow

```bash
npm ci
cp .env.example .env
docker compose up -d
npm run db:generate
npm run db:migrate
npm run dev
```

Set `NODE_ENV=development`, the local `DATABASE_URL`, `APP_ORIGIN`,
`SUPABASE_URL`, and `SUPABASE_ANON_KEY` in `.env`. Use only the publishable
Supabase anon key; never use or commit a service-role key.

Prisma CLI configuration is in `prisma.config.ts`; it loads `.env`, while an
explicit process environment value takes precedence. Prisma 7.10.1 generates
the client into the Git-ignored `src/generated/prisma/` directory. The `dev`,
`typecheck`, `test`, `build`, and `db:seed` npm scripts generate it before
running. Generation does not connect to PostgreSQL, but the Prisma CLI still
needs a `DATABASE_URL` value.

The API listens on `http://localhost:3000`. `GET /health` and `GET /ready` are
public; authenticated resources are under `/api/v1`.

## Branch workflow

- `staging` is the default GitHub branch and integration branch. A deployed
  staging environment is not currently configured or verified.
- `main` is the stable production branch; do not use it as the integration
  branch.
- Create short-lived `feat/*`, `fix/*`, `docs/*`, and `ci/*` branches from
  `staging`. Open development pull requests against `staging` and use
  **Squash and merge**.
- Open release pull requests from `staging` to `main` after release
  validation. Use **Create a merge commit** to preserve the release boundary.
- Keep `staging` and `main` permanent. Do not delete or routinely recreate
  either branch.
- For an urgent production hotfix, branch from `main` and use a reviewed pull
  request into `main`. Promptly open a separate pull request to synchronize the
  same fix back into `staging`; run CI there and resolve divergence before the
  next release.

The CI workflow runs on pull requests targeting either permanent branch and
again after pushes to either branch. CI validates code only; it does not
deploy either branch. See [Testing](testing.md) for workflow checks and
required status-check names, and [Deployment](deployment.md) for release
validation and rollback guidance.

## Commands

| Command                    | Purpose                                                 |
| -------------------------- | ------------------------------------------------------- |
| `npm run dev`              | Start the development server with reload                |
| `npm run validate`         | Run formatting, lint, typecheck, unit tests, and build  |
| `npm run build:render`     | Build and validate the native Render production runtime |
| `npm run test`             | Run the mocked Vitest suite                             |
| `npm run test:coverage`    | Run unit tests with coverage                            |
| `npm run test:integration` | Run guarded PostgreSQL integration tests                |
| `npm run test:watch`       | Run Vitest in watch mode                                |
| `npm run db:generate`      | Explicitly generate the Prisma client                   |
| `npm run db:migrate`       | Create/apply a local development migration              |
| `npm run db:studio`        | Open Prisma Studio                                      |
| `npm run db:reset`         | Reset the local development database                    |
| `npm run db:seed`          | Generate the client and seed development data           |

Prisma 7 no longer generates the client automatically after migrations.
Run `npm run db:generate` after changing the schema or applying a migration
before using the updated client. Seeding is also explicit; run
`npm run db:seed` when development seed data is needed.

`db:reset` is destructive and is only for the local development database.
Integration database operations use the separate guarded workflow documented in
[Testing](testing.md).

## Conventions

Domain modules under `src/modules/<name>/` keep routes, schemas, services, and
repositories together. Routes handle HTTP, schemas validate input, services
enforce business rules and serialization, and repositories own Prisma queries.
Use the existing response, error, naming, and testing conventions before
introducing a new abstraction.

## Feature workflow

1. Read the relevant [architecture](architecture.md), [domain](domain.md),
   [API](api.md), and [database](database.md) guidance, then inspect the nearest
   module and its tests.
2. Keep HTTP handling and Zod validation at the route/schema boundary,
   financial and ownership rules in services, and Prisma access in
   repositories.
3. Add focused regression tests, including cross-user and referenced-resource
   ownership cases where relevant. Prefer HTTP-boundary coverage; use
   PostgreSQL integration tests for persistence, constraints, concurrency, and
   migration behavior.
4. For schema changes, create a local migration and commit it together with
   `prisma/schema.prisma`; regenerate the client before using the changed
   schema. Never use development migration/reset commands against deployed or
   unidentified databases.
5. When an API contract changes, check the
   [frontend repository](https://github.com/bastiegag/dwmc-client) for consumer
   compatibility and coordinate the rollout. Update the canonical docs in the
   same change.
6. Run the smallest relevant tests, then `npm run validate` and the guarded
   `npm run test:integration` when the change affects persistence or ownership.

For complete PostgreSQL test setup, target restrictions, and cleanup behavior,
see [Testing](testing.md). The pull-request CI has separate quality and
PostgreSQL integration jobs; neither deploys the application.

## Environment and secrets

`.env` is local-only and ignored by Git. Do not print or commit database
credentials, Supabase secrets, or production configuration. The backend uses
Supabase only for authentication; application data remains in local
PostgreSQL.
