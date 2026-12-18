# Architecture

## Runtime and trust boundaries

The browser obtains an access token from Supabase Auth and sends it to the
backend. The local-first V1 backend is a Node.js/Hono service; it uses Prisma
and PostgreSQL for application data. Supabase is used for authentication only.

```text
Browser -> Supabase Auth -> bearer token -> Hono API
                                      -> verified identity -> user profile
                                      -> domain service -> repository
                                      -> Prisma -> PostgreSQL
```

`UserProfile.authUserId` links the verified Supabase identity to locally owned
records. The backend never accepts a client-supplied profile ID as authority.
Frontend route protection is not a substitute for backend authorization.
Details of authentication and ownership controls are in [Security Model](security.md);
domain concepts and invariants are in [Domain Model](domain.md).

## Request lifecycle

`src/server.ts` starts the Hono Node server on `PORT` (default `3000`) and
binds to `0.0.0.0`. It closes the HTTP server and Prisma client on `SIGINT` and
`SIGTERM`.

The application in `src/app.ts` applies the request body limit, secure
response headers, configured-origin CORS, and request logging. It exposes
public `GET /health` and `GET /ready` routes; readiness checks PostgreSQL
connectivity. Resource routes are mounted under `/api/v1` and require auth.
`APP_ORIGIN` is a single explicit CORS origin.

The auth middleware verifies bearer tokens with
`supabase.auth.getUser(token)` and stores the trusted identity in Hono context.
Services resolve or initialize that identity's local profile before working
with business records. The API's route inventory and response contract are in
[API Design](api.md).

## Module boundaries

Domain modules under `src/modules/<name>/` keep related routes, schemas,
services, and repositories together. This repository does not use a separate
controller layer.

| Layer        | Responsibility                                                                          |
| ------------ | --------------------------------------------------------------------------------------- |
| Routes       | HTTP methods/paths, request parsing, authentication middleware, and service delegation. |
| Schemas      | Zod validation for request bodies and query parameters.                                 |
| Services     | Domain rules, ownership checks, transactional workflows, and response serialization.    |
| Repositories | Prisma reads/writes; user-owned queries are scoped to the resolved profile.             |
| Shared code  | Cross-cutting errors, HTTP envelopes, dates, money, logging, and validation helpers.    |

Current modules are `auth`, `sections`, `categories`, `accounts`,
`transactions`, `budget-sections`, `budgets`, `summary`, and `profile`.

## Persistence and financial calculations

Prisma models and PostgreSQL constraints are defined in
[`prisma/schema.prisma`](../prisma/schema.prisma). The generated Prisma client
is Git-ignored under `src/generated/prisma/`. Application and seed code share
the Prisma Client factory, which uses the official PostgreSQL driver adapter.
The application imports the generated client rather than generating a second
client from `@prisma/client`.

Financial calculations are authoritative in services. Persisted monetary
values use PostgreSQL `Decimal(12,2)`; transaction changes and stored account
balance effects run atomically. See [Account Balance Management](account-balances.md)
and [Database](database.md).

The `effect` package is present transitively through Prisma configuration in
the dependency graph, but application routes and services do not use Effect as
an application framework. Its advisory and current release implications are
documented in [Security Model](security.md).
