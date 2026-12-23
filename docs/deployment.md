# Production Deployment

## Status

This repository is local-first. The native Node.js 24 Render build is now
defined by `npm run build:render`, but this repository does not define a Render
service, deployment workflow, hosted database, remote migration job, or
production secrets. GitHub Actions validates code and runs isolated tests; it
does not deploy the API. No staging or production deployment requirement below
should be read as remotely verified.

`staging` is the GitHub default branch and integration branch; `main` is
reserved for stable production releases. Neither branch currently has a
verified deployment. No current staging API URL is documented or available;
`http://localhost:3000` is local development only.

| Capability                    | Intended strategy                                                     | Status                                                                                                              |
| ----------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Frontend development branches | Vercel Preview deployments                                            | Planned in the companion `dwmc-client`; no verified Preview URL.                                                    |
| Frontend staging              | Automatic deployment from `staging`                                   | Planned in the companion frontend; no verified staging URL.                                                         |
| Backend staging               | Native Node.js 24 Render deploy after successful CI                   | The native build is defined and locally validated; Render staging remains pending manual verification.              |
| Supabase                      | Separate staging and future production projects                       | Planned; no environment projects or URLs were verified.                                                             |
| Database migrations           | Explicit, reviewed operation separate from backend runtime deployment | The procedure and least-privilege roles are documented below; no remote migration runner or database is configured. |
| Production release            | Controlled release from `main`                                        | Planned; no production service or deployment pipeline is configured.                                                |
| Versioning                    | SemVer, Git tag, and GitHub Release                                   | Planned; there is no release/tag workflow or published release.                                                     |

GitHub deployment records and application deployment environments were not
present when this document was reviewed. Confirm and record the real frontend,
API, and Supabase URLs before treating any environment as available.

## Native Render runtime

Render web-service configuration for the native deployment must use:

| Setting           | Value                                                                                                                  |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Node.js version   | `24.x`, enforced by `package.json` `engines.node`; set Render's Node version setting to `24` if the service exposes it |
| Build command     | `npm run build:render`                                                                                                 |
| Start command     | `npm start`                                                                                                            |
| Health check path | `/health`                                                                                                              |

`npm run build:render` performs a clean lockfile install with
`npm ci --include=dev --ignore-scripts` so the build toolchain remains
available even when Render sets `NODE_ENV=production`. It generates the Prisma
client, compiles TypeScript, replaces the development install with
`npm ci --omit=dev --omit=optional --ignore-scripts`, runs
`npm ls --omit=dev --omit=optional --depth=0`, and runs the blocking
`npm audit --omit=dev --omit=optional` check. It then verifies that
`dist/server.js` exists and that `effect`, `mysql2`, `prisma`, and
`@prisma/config` cannot be resolved from the production dependency tree.
Prisma generation always receives the non-sensitive loopback
`postgresql://127.0.0.1:5432/dwmc_build?schema=public` build-only URL; it does
not connect to that URL and never copies a runtime secret into the artifact.

The native build does not run migrations. Render runtime configuration must
provide `NODE_ENV=production`, `PORT` as supplied by Render,
`DATABASE_URL`, `APP_ORIGIN`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and the
documented `RATE_LIMIT_*` settings where non-default limits are required.
`DATABASE_URL` must use the approved PostgreSQL TLS and certificate settings
for the target environment. The web process must use the least-privilege
runtime database role, never the migration role.

### Native staging migration and verification

Before the first native staging start, use the separately approved migration
runner and staging migrator credentials to apply forward migrations. Do not run
`prisma migrate dev`, `prisma db push`, or `prisma migrate reset` against
staging:

```bash
DATABASE_URL='postgresql://...dwmc_migrator...&schema=dwmc&sslmode=verify-full&sslrootcert=...' \
  npm ci
npm exec prisma migrate deploy
```

Keep the migration URL out of shell history and logs. Verify migration status,
TLS certificate/hostname validation, schema grants, and that the runtime role
cannot access `_prisma_migrations` before starting the web service. Then deploy
the selected commit to Render staging with the commands above and verify:

1. `/health` and `/ready` responses and logs;
2. graceful termination by restarting the service and confirming a clean
   shutdown;
3. Supabase authentication, sign-out, and representative CRUD/transaction
   operations using synthetic staging accounts and data only;
4. rate-limit behavior and PostgreSQL TLS connectivity; and
5. the exact commit and environment configuration used by the service.

These checks are the required manual staging verification for issue #20.
Local build and test results do not establish that Render uses the native
runtime or the intended staging services.

### Rollback

Keep the current Docker deployment unchanged while native staging is being
validated. If the native service fails startup, health/readiness, TLS,
authentication, rate-limit, CRUD, transaction, or shutdown checks, stop the
native rollout and restore the last known-good Docker deployment and its
configuration. Do not roll back a database schema by assumption; use the
reviewed forward-fix or database recovery procedure. Record the failed commit,
observed symptoms, logs without secrets, and the restoration result before
retrying.

## Production image

The image uses three stages:

1. The `node:24-bookworm-slim` build stage installs the lockfile, generates
   Prisma Client, and compiles `src/` to `dist/`. OpenSSL is installed only in
   this stage for Prisma CLI compatibility.
2. The production-dependency stage runs
   `npm ci --omit=dev --omit=optional --ignore-scripts`, verifies the
   top-level dependency tree and absence of Prisma CLI/Effect packages, and
   runs `npm audit --omit=dev --omit=optional`.
3. The final stage is
   `gcr.io/distroless/nodejs24-debian13:nonroot`. It contains the Node runtime,
   production dependencies, compiled JavaScript, and package metadata only.
   The Distroless Node entrypoint runs `dist/server.js` directly as UID 65532;
   the runtime includes neither a shell nor npm.

The optional dependency omission is intentional. With this Prisma version,
`@prisma/client` declares the Prisma CLI as an optional peer; omitting optional
dependencies keeps `prisma`, `@prisma/config`, and the transitive `effect`
package out of the runtime image. This narrows the deployed artifact but does
not remove the advisory from the default lockfile graph or close issue #1.
The production dependency install does not run package lifecycle scripts
because Prisma Client was generated in the build stage.

Build and run the image locally without putting secrets in the image:

```bash
docker build --pull -t dwmc-api:local .
docker run --rm --init --env-file .env \
  -p 3000:3000 \
  dwmc-api:local
```

The intended Render runtime supplies `PORT`; the image defaults to `3000` for
local use. The
container has no migration command or migration credentials. For a local
production-image check, run the container with a local PostgreSQL
`DATABASE_URL`, then request `/health` and `/ready`; inspect the running
process with `docker exec` and confirm it is not root. Also inspect
`npm ls --omit=dev --omit=optional --depth=0` and run
`npm audit --omit=dev --omit=optional` in a disposable runtime container.
The expected runtime tree contains no Prisma CLI, `@prisma/config`, or
`effect`.

`DATABASE_URL` may include `sslmode=verify-full` and an externally mounted
`sslrootcert` path. For Render, provide the CA certificate through the
platform's secret-file mechanism (or an equivalent protected mount), make the
path readable by the `node` user, and reference that path in the injected
connection URL. Never copy a CA certificate, credential, `.env` file, or
environment-specific setting into the image or pass it as a build argument.

The server closes its listener before disconnecting Prisma on `SIGTERM` or
`SIGINT`; repeated signals are ignored while shutdown is in progress. Render
should allow its normal termination grace period so in-flight requests can
finish.

### Local image validation record

The image was built locally on 2026-12-18 as `dwmc-api:validation` from the
committed Dockerfile. The final image measured **486,141,945 bytes
(463.62 MiB)** and ran with `User=node` (UID/GID 1000). The runtime container
reported `/health` as `200`, `/ready` as `200` against the local
`dwmc_api_test` PostgreSQL database, and completed a profile/account/transaction
CRUD flow plus an atomic Prisma transaction. Sending `SIGTERM` produced the
expected shutdown log and a clean container exit.

Inside the final container, `npm audit --omit=dev --omit=optional` reported
zero vulnerabilities. `npm ls` confirmed that `effect`, `prisma`, and
`@prisma/config` were absent. The runtime filesystem contained compiled
JavaScript and required runtime dependencies only: application source,
migrations, tests, source maps, declarations, documentation, environment
files, certificates, and private-key files were absent. Image configuration
and build history contained no credentials or private keys. The base package
documentation contains a synthetic private-key example from `dotenv`; it is
not an application secret.

The build-stage `npm ci` still reports three high vulnerabilities because the
Prisma CLI development graph contains the tracked Effect advisory. The
runtime install reports zero vulnerabilities, and Prisma generation completes
without warnings after installing OpenSSL in the build stage. The build uses a
non-secret placeholder `DATABASE_URL` only because Prisma 7 requires the
variable while loading configuration; it never connects to that URL and the
value is not copied into the runtime stage.

The runtime was also tested with a read-only CA certificate mounted at
`/run/secrets/pg-ca.crt` and a connection URL using
`sslmode=verify-full&sslrootcert=/run/secrets/pg-ca.crt`. The certificate file
was read successfully and the connection reached PostgreSQL TLS negotiation.
The local PostgreSQL instance is configured without SSL, so it correctly
rejected that connection; a successful certificate and hostname verification
requires a TLS-enabled PostgreSQL endpoint and was not tested against remote
Supabase.

### Image size comparison and optimization

The initial `463.62 MiB` measurement was an `arm64` image. To compare runtime
choices consistently for Render, all alternatives were built for `linux/amd64`
and measured with `docker image inspect --format '{{.Size}}'` after starting
each image so Docker Desktop had unpacked its layers:

| Runtime image                        | Size (bytes) | Size (MiB) | Result                                         |
| ------------------------------------ | -----------: | ---------: | ---------------------------------------------- |
| `node:24-bookworm-slim` baseline     |  467,373,572 |     445.72 | Debian slim                                    |
| `node:24-alpine`                     |  377,439,572 |     359.95 | Compatible; npm and Alpine shell retained      |
| Alpine with only the Node executable |  333,193,527 |     317.76 | Compatible, but custom runtime assembly        |
| Distroless Node 24 Debian 12         |  336,361,770 |     320.78 | Rejected; runtime was Node 24.14.0             |
| Distroless Node 24 Debian 13         |  348,154,473 |     332.03 | Selected; Node 24.24.0, non-root, no shell/npm |

The selected Distroless runtime reduces the same-platform baseline by
119,219,099 bytes (**113.70 MiB / 25.51%**). The 250 MiB goal was not reached
by any tested candidate. The custom Alpine image with only the Node executable
was 14.27 MiB smaller, but requires manually assembling the Node binary and
its Alpine runtime libraries. The selected official Distroless Node image
reduces the runtime attack surface by shipping no shell or package manager
while retaining Node 24.24.0; this is the preferred security/maintenance
trade-off.

The Docker image size is not the same as the live merged filesystem size.
`docker image inspect` accounts for image layer content, including lower-layer
files later removed by whiteouts; `du` inside a container reports only files
visible in the merged filesystem. For example, the amd64 slim baseline measured
445.72 MiB by image inspection and about 335 MiB live with `du`. `docker
history` is useful for attributing layer deltas, but its displayed sizes are
rounded and are not a substitute for one consistent image-size measurement.

The Distroless production-dependency stage reports zero npm audit findings
and verifies the installed tree before copying it into the final image. npm is
intentionally absent from the runtime, so the final container cannot run npm
commands; run the documented dependency checks in the build/dependency stage.
The final image was also exercised on linux/amd64 against local PostgreSQL:
health/readiness, CRUD, transactions, external CA-file readability, and
SIGTERM shutdown passed. Full certificate-chain and hostname verification was
not possible because the local PostgreSQL endpoint does not enable TLS.

CI also scans the final Distroless runtime image with Trivy and retains the
JSON report, immutable image identity, and inspection metadata. The scan fails
for unapproved HIGH or CRITICAL findings; see
[Production Image Security Scanning](image-security-scanning.md) for the
exception process and safe failure-path test. This repository has no Render
service definition or registry deployment workflow, so it cannot currently
verify that Render deploys the exact CI-scanned image rather than independently
rebuilding from source. A release must close that digest comparison gap before
claiming deployed-image verification.

The package is currently private and declares version `0.1.0`. A planned
`v1.0.0-beta.1` release does not by itself configure a deployment or make the
backend production-ready.

## Runtime contract

The service uses Node.js 24 and starts with `npm start` after `npm run build`.
The production build runs Prisma client generation before TypeScript
compilation. Preserve the generated client in the runtime artifact; it is
written to the Git-ignored `src/generated/prisma/` directory.

The runtime requires:

| Variable            | Requirement                                                                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `APP_ORIGIN`        | Exact browser origin allowed by CORS, including scheme and port where applicable.                                                                 |
| `DATABASE_URL`      | PostgreSQL connection string for the application database. Keep credentials secret and restrict network access.                                   |
| `SUPABASE_URL`      | Supabase Auth project URL.                                                                                                                        |
| `SUPABASE_ANON_KEY` | Supabase publishable anon key; do not substitute a service-role key.                                                                              |
| `NODE_ENV`          | Defaults to `development`; explicitly set `production` in deployment.                                                                             |
| `PORT`              | Defaults to `3000`; set to the port provided by the selected runtime when required.                                                               |
| `RATE_LIMIT_*`      | Optional bounded in-process rate-limit window, key capacity, and route-group limits; see [Security Model](security.md#http-controls-and-privacy). |

The application binds to `0.0.0.0`. The deployment edge must provide HTTPS,
appropriate ingress restrictions, and the exact `APP_ORIGIN` configuration.
`GET /health` is a process liveness response. `GET /ready` checks PostgreSQL
connectivity and returns `503` when it is unavailable; both routes are public.

Rate limiting is enforced in the API process. It is intentionally not a
substitute for Render or edge-level abuse controls: counters reset on process
restart, and separate instances have independent counters. Do not assume
`X-Forwarded-For` identifies a client; the application ignores forwarding
headers unless a future deployment design provides verified proxy metadata.
Configure and verify any platform-level controls separately as part of
[issue #2](https://github.com/bastiegag/dwmc-api/issues/2).

## Release validation and deployment order

The intended branch and merge process is documented in
[Development](development.md#branch-workflow). For each change, require the
existing quality and PostgreSQL integration checks before merging to
`staging`. When staging services are configured, validate `/health`,
`/ready`, authentication, API ownership boundaries, and the frontend's
representative user flows against the staging Supabase project. No staging
URLs are currently available, so live pre-production validation cannot yet be
performed.

For a controlled production release, open a reviewed pull request from
`staging` to `main` and require the same CI checks. Review the release artifact,
security and dependency findings, frontend/API compatibility, and migration
plan before merging with **Create a merge commit**. After production hosting is
approved and configured, deploy the reviewed `main` revision to Render only
after successful CI. Apply any database migration separately through the
reviewed migration procedure below; the API runtime must never run migrations
at startup. Verify health/readiness, authentication, core API flows, logs, and
monitoring after deployment.

Once the release process is approved, assign a Semantic Version (SemVer) Git
tag to the release commit and publish GitHub Release notes. Prerelease tags
such as `v1.0.0-beta.1` require explicit release approval. There is currently
no release/tag automation, configured Render deployment, or published
release.

## Database and migrations

The committed migration history contains:

1. `20260702000000_initial`
2. `20261211120000_add_protected_default_account`

The consolidated initial migration is intended for a fresh local database; it
is not a production upgrade path or a way to baseline an existing database.
`npm run db:migrate` invokes `prisma migrate dev` and is for local development
only. Do not use it, `prisma db push`, or `prisma migrate reset` against a
production or unidentified database.

The application image never runs migrations. Before deployment, design and
review a forward-only migration/baselining strategy for the actual database
state. Run migrations as an explicit, controlled operation using a
CLI-capable migration runner and `dwmc_migrator`, separate from the
least-privilege `dwmc_runtime` credential used by the web service. Verify
rollback and recovery behavior without assuming schema rollback is safe.

For each release, from a trusted migration runner with the repository checkout
and the migration CA certificate:

```bash
DATABASE_URL='postgresql://...dwmc_migrator...&schema=dwmc&sslmode=verify-full&sslrootcert=...' \
  npm ci
npm exec prisma migrate deploy
```

Use the secret manager to supply the complete URL; do not place it in shell
history, logs, source control, or the application image. Re-run the schema
grant procedure as the migrator after a successful migration, verify the
runtime role cannot access `_prisma_migrations`, and only then restart or
scale the web service with its distinct `dwmc_runtime` URL. `prisma migrate
dev`, `prisma db push`, and `prisma migrate reset` remain local-development
commands only.

### Planned Supabase staging schema and roles

The schema and role procedure below describes a future, empty staging database;
it is not evidence that a staging Supabase project or database currently
exists. Keep staging and production Supabase projects, credentials, and
redirect configuration separate.

For a new, empty Supabase staging database, use the dedicated `dwmc` schema.
This keeps application objects separate from `public` and from Supabase-managed
schemas. The existing Prisma 7 configuration gets the migration connection from
`prisma.config.ts`; `prisma migrate deploy` uses the connection URL's `schema`
parameter. The PrismaPg factory reads that same parameter and passes it as the
adapter schema and PostgreSQL connection `search_path`; raw SQL therefore
resolves in `dwmc` too. The committed migration SQL is unqualified, so both
existing migrations run in the selected schema without editing migration
history or adding schema annotations. Use the same `schema=dwmc` value for
migration and runtime URLs.

This selector preserves local development: the existing local `.env`,
`.env.example`, Docker Compose service, and integration-test configuration
continue to target `public`. Do not change those URLs to `dwmc` unless you
intentionally provision and migrate a local `dwmc` schema as well.

Provisioning uses two SQL scripts because Supabase's `postgres` role is not a
true PostgreSQL superuser. The role/bootstrap script is
[`scripts/supabase-provision-database.sql`](../scripts/supabase-provision-database.sql);
run it in the SQL Editor as `postgres`. It requires `CREATEROLE` and ownership
of the connected database so it can grant the migrator temporary schema-create
permission. The previous procedure's unconditional `ALTER ROLE ... NOSUPERUSER`
and `ALTER ROLE ... SET search_path` statements attempted to alter existing
roles. Supabase's `postgres` role can create roles but is not a true
superuser; removing the `SUPERUSER` attribute from an existing superuser role
requires a true superuser and produced the reported `42501`. The previous
`ALTER SCHEMA ... OWNER` and `ALTER DEFAULT PRIVILEGES FOR ROLE ...` operations
also ran under the wrong role. The updated bootstrap creates missing,
least-privilege application roles, but **never alters roles or memberships**.
Existing attributes and memberships are checked; unsafe or unexpected state
stops the transaction for manual inspection.

The schema and object-grant script is
[`scripts/supabase-provision-schema.sql`](../scripts/supabase-provision-schema.sql);
run it through a verified Session pooler connection as `dwmc_migrator`. That
role creates and owns `dwmc`, and configures grants on objects it owns. Neither
script modifies Supabase-managed roles or schemas. Neither script contains a
password. After the bootstrap script creates missing roles, set separate,
random passwords for them in the Supabase Dashboard's Database → Roles page;
never put passwords in a script, repository, or command history. Use these
dedicated role names only. If either name already exists for another purpose,
inspect its ownership and direct grants before proceeding.

Role responsibilities:

| Role            | Grants and limits                                                                                                                                                                                                                      |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dwmc_migrator` | Owns `dwmc` and objects created by migrations; has database `CONNECT` and schema-owner DDL permissions. It has no superuser, role creation, database creation, replication, or RLS-bypass privileges.                                  |
| `dwmc_runtime`  | Has database `CONNECT`, schema `USAGE`, and `SELECT`/`INSERT`/`UPDATE`/`DELETE` on application tables, plus enum `USAGE` and sequence `USAGE`/`SELECT`. It cannot create objects in `dwmc`, and has no access to `_prisma_migrations`. |

The migrator-run script revokes `PUBLIC` access on the application schema and
its tables, sequences, and enums, and configures default grants for objects
created by `dwmc_migrator`. It does not grant either application role
membership in Supabase's `anon`, `authenticated`, `service_role`, or other
managed roles. Both roles use `NOINHERIT`; any existing membership is treated
as an error rather than revoked. PostgreSQL privileges granted to `PUBLIC` are
inherited by every role and cannot be canceled with a role-specific `REVOKE`.
In particular, some PostgreSQL versions grant `USAGE` on `public` to `PUBLIC`;
audit effective access to `public` and Supabase-managed schemas in the target
project. The scripts intentionally do not revoke global Supabase privileges
or alter managed-schema grants.

The default privileges apply to new tables, sequences, and types created by
`dwmc_migrator`, so future application migrations receive runtime access. The
metadata table is the intentional exception: the migrator-run script revokes
runtime access to `_prisma_migrations`. Run that script again after each
migration deployment and before application traffic resumes.

#### Connection strings and TLS

In the Supabase Dashboard, open **Connect**, select **Session pooler**, and
download the database root certificate from **Database → Settings**. Store the
certificate on the host running the API and on the trusted migration runner.
Use the Session pooler host and project reference shown for the target project.
The custom-role username through the shared Session pooler includes the project
reference:

```text
postgresql://dwmc_migrator.<PROJECT_REF>:<URL_ENCODED_PASSWORD>@<SESSION_POOLER_HOST>:5432/postgres?schema=dwmc&sslmode=verify-full&sslrootcert=<URL_ENCODED_CERTIFICATE_PATH>
postgresql://dwmc_runtime.<PROJECT_REF>:<URL_ENCODED_PASSWORD>@<SESSION_POOLER_HOST>:5432/postgres?schema=dwmc&sslmode=verify-full&sslrootcert=<URL_ENCODED_CERTIFICATE_PATH>
```

Replace placeholders using secret-manager values and the Dashboard's exact
Session pooler details. URL-encode the password and certificate path as
required. `sslmode=verify-full` requires TLS, verifies the certificate chain,
and verifies the pooler hostname; `sslrootcert` points to the downloaded CA
certificate. Do not weaken this to `require`, which encrypts but does not
authenticate the server. Keep each complete URL in the corresponding migration
or runtime secret, not in source control or logs.

#### Provision and deploy

1. Create a fresh Supabase staging project or confirm the target is an empty,
   disposable staging database. Do not run this initial migration history
   against a database containing an existing application schema.
2. In **Connect**, record the Session pooler hostname and project reference;
   download the database root certificate.
3. Run `scripts/supabase-provision-database.sql` in the SQL Editor as the
   administrative `postgres` role. It targets the database to which the editor
   is connected. Missing roles are created with restricted attributes. If
   either role already exists with unexpected attributes or any membership,
   the script aborts without altering it; inspect and resolve that state before
   retrying.
4. In **Database → Roles**, set distinct random passwords for
   `dwmc_migrator` and `dwmc_runtime`. The bootstrap script temporarily grants
   database `CREATE` to `dwmc_migrator` only while schema `dwmc` does not yet
   exist. Connect through the Session pooler as `dwmc_migrator` and run the
   schema script:

    ```bash
    psql "host=<SESSION_POOLER_HOST> port=5432 dbname=postgres user=dwmc_migrator.<PROJECT_REF> sslmode=verify-full sslrootcert=<PATH_TO_CA_CERTIFICATE>" \
      -v ON_ERROR_STOP=1 \
      -f scripts/supabase-provision-schema.sql
    ```

    `psql` prompts for the role password. This command omits Prisma's
    `schema=dwmc` URL parameter because it is a Prisma option; the SQL itself
    qualifies the schema.

5. Re-run `scripts/supabase-provision-database.sql` in the SQL Editor as
   `postgres`. Since `dwmc` now exists with the correct owner, this revokes the
   temporary database `CREATE` grant from `dwmc_migrator`. Verify it is false
   before migration. If schema provisioning failed before creating `dwmc`,
   rerun the bootstrap script, then retry the schema script.
6. Configure `DATABASE_URL` for a trusted migration job with the
   `dwmc_migrator` Session pooler URL. Keep the migration job separate from the
   application runtime and retrieve the secret from the deployment secret
   manager. Apply only committed migrations:

    ```bash
    npm exec prisma migrate deploy
    ```

    Do not use `prisma migrate dev`, `prisma db push`, or `prisma migrate reset`
    against staging or production. This repository's initial migration is for a
    fresh database; an existing database needs a separately reviewed
    forward-only migration and baselining plan.

7. After migrations finish, connect as `dwmc_migrator` and rerun
   `scripts/supabase-provision-schema.sql`. This grants runtime access to new
   application objects and reasserts the `_prisma_migrations` denial. Then
   configure the API's `DATABASE_URL` with the distinct `dwmc_runtime` URL.
   Start the API only after the role, schema, migration, grants, certificate,
   and connection checks below succeed.

#### Verify, recover, and roll back

After provisioning and migration, inspect role flags, memberships, schema
ownership, and effective privileges in the SQL Editor:

```sql
SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolinherit,
       rolreplication, rolbypassrls
FROM pg_roles
WHERE rolname IN ('dwmc_migrator', 'dwmc_runtime');

SELECT parent.rolname AS granted_role, member.rolname AS member
FROM pg_auth_members AS membership
JOIN pg_roles AS parent ON parent.oid = membership.roleid
JOIN pg_roles AS member ON member.oid = membership.member
WHERE member.rolname IN ('dwmc_migrator', 'dwmc_runtime');

SELECT n.nspname, owner.rolname AS schema_owner,
       has_schema_privilege('dwmc_runtime', n.oid, 'USAGE') AS runtime_usage,
       has_schema_privilege('dwmc_runtime', n.oid, 'CREATE') AS runtime_create
FROM pg_namespace AS n
JOIN pg_roles AS owner ON owner.oid = n.nspowner
WHERE n.nspname NOT LIKE 'pg_%'
  AND n.nspname <> 'information_schema'
ORDER BY n.nspname;

SELECT has_database_privilege('dwmc_migrator', current_database(), 'CREATE')
       AS migrator_can_create_schemas,
       has_database_privilege('dwmc_runtime', current_database(), 'CREATE')
       AS runtime_can_create_schemas;

SELECT has_table_privilege('dwmc_runtime', migration_table.oid, 'SELECT')
       AS runtime_can_read_migration_metadata,
       has_table_privilege('dwmc_runtime', migration_table.oid, 'UPDATE')
       AS runtime_can_update_migration_metadata
FROM pg_class AS migration_table
JOIN pg_namespace AS migration_schema
  ON migration_schema.oid = migration_table.relnamespace
WHERE migration_schema.nspname = 'dwmc'
  AND migration_table.relname = '_prisma_migrations';
```

Expected: both roles have every elevated flag set to `false`; the membership
query returns no rows; `dwmc` is owned by `dwmc_migrator`; runtime `USAGE` is
true and `CREATE` is false; both migration metadata checks are false. Runtime
should have no effective `USAGE` or `CREATE` on Supabase-managed schemas, and
both database `CREATE` checks should be false after the schema exists.
Review any `public` access separately because PostgreSQL may grant `USAGE` on
that schema to `PUBLIC`; this procedure does not remove shared Supabase
privileges. Confirm that application tables/enums are in `dwmc` and that no
application objects were created in `public`. Test both URLs from their actual
hosts with certificate verification enabled. Verify normal profile provisioning,
transactions, and CRUD through the application, and confirm the runtime
connection cannot create a table in `dwmc` or update `_prisma_migrations`.

If migration or verification fails, stop deployment and preserve the database.
Inspect migration status and logs using the migration credential; do not edit
or mark committed migrations applied. Prefer a reviewed forward fix. To roll
back an application release, restore the previous application artifact and its
compatible runtime configuration; do not assume database DDL can be rolled
back safely. Restore from a verified backup only under the project's recovery
procedure. Drop `dwmc` or either role only for a confirmed disposable staging
project after explicit approval and backup review, never as automatic failure
cleanup.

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
