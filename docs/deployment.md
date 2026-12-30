# Production Deployment

## Status

The native Node.js 24 Render build is defined by `npm run build:render`. The
Render deployment workflow is defined in
[`.github/workflows/deploy-render.yml`](../.github/workflows/deploy-render.yml).
It does not modify Render configuration: Render remains responsible for
building, hosting, and running the native application.

`staging` is the GitHub default branch and integration branch; `main` is
reserved for stable production releases. Native staging acceptance is recorded
in issue #20, but its URL is intentionally not duplicated here;
`http://localhost:3000` is local development only.

| Capability                    | Intended strategy                                                  | Status                                                                                                             |
| ----------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Frontend development branches | Vercel Preview deployments                                         | Planned in the companion `dwmc-client`; no verified Preview URL.                                                   |
| Frontend staging              | Automatic deployment from `staging`                                | Planned in the companion frontend; no verified staging URL.                                                        |
| Backend staging               | Native Node.js 24 Render deploy after successful CI                | Native staging accepted; manual GitHub Actions deployment succeeded; automatic deployment verification is pending. |
| Supabase                      | Separate staging and future production projects                    | Planned; no environment projects or URLs were verified.                                                            |
| Database migrations           | Manual GitHub Actions workflow, separate from CI and Render deploy | Workflow implemented; no GitHub migration Environment or live migration has been configured or verified.           |
| Production release            | Controlled release from `main`                                     | Read-only release preview implemented; production service and complete gated release pipeline are not configured.  |
| Versioning                    | SemVer, Git tag, and GitHub Release                                | Preview validates a candidate only; no tag, release, or package publication has been created.                      |

The workflow uses the protected GitHub Environments `staging` and
`production`. Each environment must provide only its own `RENDER_API_KEY`
secret and `RENDER_SERVICE_ID` and `API_BASE_URL` variables. Following
[Render API key permissions](https://render.com/docs/api-keys.md#permissions),
grant the key only Deploys **Run** permission (and Services **Read** only if
the selected API operations require it). This permits triggering and reading
deployments but not changing service settings, environment variables,
databases, or other workspace resources. Render keys are workspace-scoped, so
the workspace and member role remain additional trust boundaries. Never use a
personal credential in workflow logs or repository variables.

The maintainer confirmed that the manual GitHub Actions staging deployment
succeeded, Render Auto-Deploy is disabled, and the repository variable
`RENDER_GHA_DEPLOY_ENABLED` is set to `true`. The manual deployment validates
the workflow's manual staging path; it does not demonstrate that a completed
post-merge CI run automatically triggers a staging deployment.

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

### Hosted database migration workflow

The manual GitHub Actions workflow
[`.github/workflows/migrate-database.yml`](../.github/workflows/migrate-database.yml)
is the planned hosted migration path. It is separate from the Render deploy,
requires an exact successful push-CI SHA, uses distinct protected GitHub
Environments, validates database identity and verified TLS, and applies only
migrations allowed by its conservative SQL gate. Its current full dependency
audit and the existing migration history both block hosted execution; no
staging or production migration has been run. Do not substitute a shell command
or local credential for the workflow.

Before a future approved staging migration and native service start, configure
the staging GitHub Environment, resolve the blockers, verify database grants,
and confirm the runtime role cannot access `_prisma_migrations`. Then deploy
the selected commit to Render staging and verify:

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

See [Database](database.md#controlled-hosted-migration-workflow) for the
environment-specific variables/secrets, operator approvals, migration safety
gates, recovery limits, and production restrictions.

### GitHub Actions deployment orchestration

The deployment workflow verifies a successful push-triggered `CI` run for the
exact 40-character commit SHA before it calls Render. It requires the quality,
PostgreSQL integration, and native production build jobs to succeed, confirms
that the branch tip still equals that SHA, and rejects pull-request runs and
stale revisions. It then sends `commitId` to the Render API, captures the
deployment ID, polls to a bounded timeout, verifies the deployed commit, and
checks `/health` for `{"data":{"status":"ok"}}` and `/ready` for
`{"data":{"status":"ready","database":"connected"}}`, both with HTTP 200.
Transient API and smoke-test failures receive bounded retries.

Render polling uses
`GET /v1/services/{serviceId}/deploys/{deployId}`. The deployment response must
contain `commit.id`; recognized terminal statuses are `live`,
`build_failed`, `pre_deploy_failed`, `update_failed`, `canceled`, and
`deactivated`. The workflow job timeout and request timeout are both bounded.

Deployment creation is intentionally not retried. A timeout, connection reset,
or server error after the create request may mean Render accepted the deploy.
Reconcile before retrying by listing the service's recent deploys in the Render
Dashboard or API, locating the requested commit, and retrieving the candidate
with the service-scoped deploy endpoint above. If no matching deploy exists
after provider state is confirmed, dispatch the workflow once again; never
blindly repeat an ambiguous POST.

Automatic staging deployment is now enabled: Render Auto-Deploy is disabled
and the maintainer has set `RENDER_GHA_DEPLOY_ENABLED=true`. For each new
commit pushed to `staging`, the existing CI workflow must complete successfully
first. Its `workflow_run` event then starts the staging deployment job, which
checks the successful CI run and required jobs, confirms that the staging
branch tip still matches the validated commit, and requests a Render deploy
for that exact SHA. The job waits for Render, checks the returned commit, then
requires both health and readiness smoke tests to pass.

Automatic deployment has not yet been verified. After the next staging change
is merged, confirm that a successful post-merge CI run starts exactly one
`Deploy staging after CI` job, that its summary records the requested and
deployed SHA and deployment ID, and that `/health` and `/ready` both pass.
Confirm there is only one Render deployment for that commit. If CI fails, the
workflow must not deploy. If deployment creation reports an ambiguous
outcome, reconcile the recent Render deployments by commit before any manual
retry; do not repeat the creation request blindly.

Manual production deployment is available only from `main`, requires a full
commit SHA, requires a successful push CI run for that exact current `main`
revision, and targets the protected `production` environment. No production
automatic trigger exists. A missing environment secret or variable fails
before any Render request. Deployment concurrency is serialized per
environment; an older queued revision fails branch-tip verification instead of
deploying stale code.

The read-only release preview in
[`release-preview.yml`](../.github/workflows/release-preview.yml) does not gate
this independent manual production dispatch. The dispatch currently enforces
its own exact-main-CI and deployment checks, but not the release-preview,
staging-acceptance, issue, or migration prerequisites. Until all production
deployment paths enforce the same reviewed prerequisites, this remains an
explicit production release blocker; a successful preview is not a control on
the Render workflow.

The workflow checks out deployment tooling from the repository default branch
(`staging`) rather than executing scripts from the revision being deployed.
GitHub verifies the selected revision and branch tip before any Render request,
which prevents an untrusted target revision from changing the deployment
orchestration code.

Render rebuilds the selected commit independently. A successful CI run proves
the source revision and checks passed, but does not guarantee byte-for-byte
identity between the CI build and the Render build. The workflow records the
requested and deployed commit, deployment ID, result, and smoke-test results
in the GitHub Actions summary. It does not print credentials or sensitive
headers.

### Rollback

If the native service fails startup, health/readiness, TLS, authentication,
rate-limit, CRUD, transaction, or shutdown checks, stop the rollout and restore
the last known-good native commit. Do not roll back a database schema by
assumption; use the reviewed forward-fix or database recovery procedure.
Record the failed commit, observed symptoms, logs without secrets, and the
restoration result before retrying. The historical Docker deployment at commit
`2fd74a7` is retained only as a recovery reference; it is not part of the
current production configuration.

## Historical Docker recovery reference

Native staging acceptance was completed and recorded in issue #20. The
production Dockerfile and container scanning configuration are removed by this
change; the last staging commit containing them is
[`2fd74a7`](https://github.com/bastiegag/dwmc-api/tree/2fd74a745df673b443638a3394fa5df34b08b62b).
Use that reviewed commit or a previously retained deployment artifact only as
a recovery reference. Do not treat the historical Docker image as a security
fix: the previously identified container `libc6` vulnerability was not fixed
by this migration.

Local Docker Compose PostgreSQL remains supported for development and guarded
integration tests. It is not a production deployment mechanism.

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
existing quality, PostgreSQL integration, and native production build checks
before merging to `staging`. When staging services are configured, validate
`/health`,
`/ready`, authentication, API ownership boundaries, and the frontend's
representative user flows against the staging Supabase project. No staging
URLs are currently available, so live pre-production validation cannot yet be
performed.

For the controlled release preview, the reviewed `staging` → `main` PR
establishes the intentional `package.json` version change. After merge, use
the exact current `main` merge SHA for the preview; it can differ from both the
staging head and the PR validation SHA, and must have its own successful push
CI run. The preview verifies the source version and proposes a release-note
range, but creates no tag or release. The full procedure and production
prerequisites are in [Development and Releases](RELEASING.md).

Production remains blocked pending protected Environment approval, isolated
services and credentials, accepted migration/TLS evidence and recovery,
verification of the exact Render commit, health/readiness and application
smoke tests, deployment concurrency and ambiguous-outcome handling, and a
reviewed rollback procedure. Keep database migrations separate from Render
deployment; the API runtime must never run migrations at startup. Publish a
SemVer tag and GitHub Release notes only at the reviewed release point after
these prerequisites are satisfied. Do not treat a green build or generated
preview as a release.

## Database and migrations

The committed migration history contains:

1. `20260702000000_initial`
2. `20261211120000_add_protected_default_account`

The consolidated initial migration is intended for a fresh local database; it
is not a production upgrade path or a way to baseline an existing database.
For an empty hosted production database, see the separate
[Production PostgreSQL First-Time Initialization
Runbook](production-database-initialization.md). It is prepared for review
only; it does not authorize execution, and the committed initial migrations
remain blocked by the dependency-audit and pending-SQL gates.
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
   before migration. If schema provisioning fails before creating `dwmc`, do
   not rerun the bootstrap script or retry schema creation: close the failed
   migrator connection, reconnect as the verified database owner, explicitly
   revoke `CREATE` on the exact target database from `dwmc_migrator`, and
   verify it is false. Inspect for partial objects and obtain separate
   approval before any retry. See the production initialization runbook's
   [safe-stop procedure](production-database-initialization.md#safe-stop-if-schema-creation-fails).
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
