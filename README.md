# Dude, Where's My Cash? API

![TypeScript](https://img.shields.io/badge/TypeScript-5.9.3-3178C6?logo=typescript&logoColor=white)
![Hono](https://img.shields.io/badge/Hono-4.13.16-E36002?logo=hono&logoColor=white)
![Prisma](https://img.shields.io/badge/Prisma-7.10.1-2D3748?logo=prisma&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Database-4169E1?logo=postgresql&logoColor=white)
![Supabase](https://img.shields.io/badge/Supabase-2.118.0-3FCF8E?logo=supabase&logoColor=white)
![Vitest](https://img.shields.io/badge/Vitest-5.1.0-6E9F18?logo=vitest&logoColor=white)

`dwmc-api` is the local Hono/TypeScript backend for DWMC, a personal budgeting application. It validates Supabase Auth access tokens, enforces ownership, and persists domain data with Prisma in local PostgreSQL.

> **Status:** Local-first V1 backend. `staging` is the default integration
> branch and `main` is reserved for stable production releases. The repository
> has a Render-ready production image, but no verified staging URL, Render
> service, or deployment pipeline. See [Development](docs/development.md) and
> [Deployment](docs/deployment.md) for the workflow and implementation status.

The companion frontend is [`dwmc-client`](https://github.com/bastiegag/dwmc-client). The web application owns presentation, routing, forms, and API consumption; this repository owns domain rules, authorization, financial data, persistence, and the HTTP contract.

## Responsibilities

- Authenticate requests with Supabase access tokens and resolve the local user profile.
- Validate request payloads and enforce ownership at the API boundary.
- Apply account, category, transaction, budget, profile, and monthly-summary rules.
- Persist application data through Prisma and local PostgreSQL.
- Expose stable response envelopes, pagination, permanent deletion safeguards, money handling, and error semantics.

## Architecture

```text
Browser -> dwmc-client (local) -> dwmc-api (local) -> Prisma -> PostgreSQL (local)
                \-> Supabase Auth (remote) -> access token -> dwmc-api
```

Supabase is used for authentication only. `UserProfile.authUserId` links the authenticated Supabase user to local application records. The API never uses Supabase PostgreSQL for domain data.

## Stack

Hono, TypeScript, Zod, Prisma, PostgreSQL, Supabase Auth, Vitest, ESLint, and
Prettier. The service is designed for local development in the current V1
workflow; Docker Compose supplies PostgreSQL.

## Prerequisites

- Node.js 24.x
- npm
- Docker and Docker Compose for local PostgreSQL
- A Supabase project with Auth enabled

## Setup

Run these steps from a fresh clone. Supabase is used for Auth only; application
data stays in the local PostgreSQL database started by Docker Compose.

```bash
npm ci
cp .env.example .env
docker compose up -d
npm run db:generate
npm run db:migrate
npm run dev
```

Prisma 7 generates its Git-ignored client under `src/generated/prisma/`.
Development, typecheck, test, build, and seed scripts generate it automatically;
see [Database](docs/database.md) for Prisma configuration and connection
details.

Before starting the API, set these values in `.env`:

```dotenv
NODE_ENV=development
PORT=3000
APP_ORIGIN=http://localhost:5182
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/dwmc_api?schema=public
SUPABASE_URL=https://<project-ref>.supabase.co
SUPABASE_ANON_KEY=<publishable-anon-key>
```

Create a Supabase project with Email provider authentication enabled. In the
Supabase dashboard, add `http://localhost:5182/**` to the Auth redirect URLs so
email confirmation and password recovery can return to the local frontend.
The project URL and publishable anon key are available in the project's API
settings. Never commit `.env` or use a service-role key in this application.

The API listens on `http://localhost:3000`. Public endpoints are `GET /health`
and `GET /ready`; authenticated resources are under `/api/v1`.

## Environment

`APP_ORIGIN`, `DATABASE_URL`, `SUPABASE_URL`, and `SUPABASE_ANON_KEY` are
required. `NODE_ENV` defaults to `development` and `PORT` defaults to `3000`.
The example file contains placeholders only. The backend uses the publishable
Supabase anon key with `supabase.auth.getUser` and does not require a
service-role key.

## Commands

```bash
npm run dev
npm run validate
npm run test
npm run test:coverage
npm run test:integration
npm run db:generate
npm run db:migrate
npm run db:studio
npm run db:reset
npm run db:seed
```

`npm run db:migrate` applies the committed migrations to a fresh local database.
The history contains the initial schema migration and the additive
default-account migration; it is not an upgrade path for databases with the
former migration history. Commit schema changes and migrations together. The
normal test suite mocks Prisma and Supabase and does not require live
credentials or a running database.

The PostgreSQL integration suite requires explicit safety variables and the
dedicated local `dwmc_api_test` database. See [Testing](docs/testing.md) for
the exact command, guard behavior, cleanup scope, and CI setup. Never point it
at `dwmc_api`, a production database, or an unidentified database.

`npm run validate` covers formatting, linting, typechecking, tests, and the
production build. CI runs its quality and PostgreSQL integration jobs on pull
requests targeting `staging` or `main`, and on pushes to either branch. CI
does not deploy the application; see [Releasing](docs/RELEASING.md) for the
branch flow.

To reset local application data, run `npm run db:reset`; this is destructive
and must only be used when intentionally discarding local data. Never use it
against a deployed or otherwise persistent database.
The optional `npm run db:seed` command creates development records and is not
required for a first run. `npm run db:studio` opens Prisma Studio for the local
database.

## Documentation

- [Architecture](docs/architecture.md)
- [Domain model](docs/domain.md)
- [API design](docs/api.md)
- [Database](docs/database.md)
- [Development](docs/development.md)
- [Testing](docs/testing.md)
- [Releasing](docs/RELEASING.md)
- [Deployment](docs/deployment.md)
- [Security model](docs/security.md)
- [Backend security audit](docs/audits/BACKEND_SECURITY_AUDIT.md)
- [Frontend repository](https://github.com/bastiegag/dwmc-client)

## License

MIT. See [LICENSE](LICENSE).
