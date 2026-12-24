# Database

## Provider and Ownership

The application uses local PostgreSQL through Prisma. `DATABASE_URL` is the
Prisma connection string for that local database. Supabase Auth is separate:
`UserProfile.authUserId` uniquely links a local profile to a Supabase Auth user.
Every business model is scoped to `UserProfile.id`.

Email remains owned by Supabase. Profile currency is a presentation/default
preference and does not convert stored amounts or mutate historical values.

## Models and constraints

The schema contains `UserProfile`, `Section`, `Category`, `Account`,
`Transaction`, `BudgetSection`, and `Budget`. The schema is authoritative for
relations, indexes, constraints, delete behavior, and Decimal fields.

```mermaid
erDiagram
    UserProfile ||--o{ Account : owns
    UserProfile ||--o{ Section : owns
    UserProfile ||--o{ Category : owns
    UserProfile ||--o{ Transaction : owns
    UserProfile ||--o{ BudgetSection : owns
    UserProfile ||--o{ Budget : owns
    Section ||--o{ Category : groups
    Category o|--o{ Transaction : categorizes
    Account o|--o{ Transaction : account
    Account o|--o{ Transaction : transfer_source
    Account o|--o{ Transaction : transfer_destination
    Category ||--o{ Budget : targeted_by
    BudgetSection ||--o{ Budget : organizes
```

Transactions may have a null category for transfers, and account references
may become null when an ordinary account is deleted. Income and expense writes
through the API assign a category.

### Integrity boundary

| Invariant                                                               | PostgreSQL                                                             | Application                                                                        |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Business records reference an existing profile                          | Profile foreign keys                                                   | Resolves profile from verified Supabase identity                                   |
| Per-user names, system keys, and budget category/month uniqueness       | Unique constraints                                                     | Validates user-facing conflicts and protected defaults                             |
| Category belongs to a section owned by the same profile                 | The section foreign key checks existence only                          | Services validate section ownership                                                |
| Transaction account/category references belong to the transaction owner | Foreign keys check referenced rows; no same-owner composite constraint | Services validate ownership before create/update                                   |
| Budget section has the same owner and month as its budget               | Composite foreign key on section ID, profile ID, and month             | Services also validate the relationship                                            |
| Monetary precision and financial type rules                             | Decimal column precision/scale and foreign keys                        | Services validate bounds, positive amounts, transaction types, and balance effects |

RLS is not configured. The application ownership checks are security-critical;
the lack of RLS is a defense-in-depth limitation, not evidence of an observed
authorization bypass. See [Security Model](security.md).

`Section.systemKey`, `Category.systemKey`, and `Account.systemKey` identify
protected per-user defaults and are unique per user. Profile initialization
transactionally provisions the `Other` section, `Uncategorized` category, and
`Main account` account; their keys and ownership remain immutable. The default
section and category display properties are editable, and the default account
name, balance, goal, color, and icon are editable. Protected defaults cannot be
deleted through the API. The default category must remain in the default
section. Deleting a section moves its categories into `Other`; deleting a
category reassigns its transactions to `Uncategorized` and deletes its budgets
atomically.

The default account starts with a zero balance, no goal, `primary` color, and
`wallet` icon. Ordinary accounts may also use the name `Main account` after the
default is renamed. When provisioning encounters an ordinary account with the
initial name, it chooses the first available deterministic suffix. API
responses expose the derived `isSystem` boolean, not the internal `systemKey`.
The backend migration backfills one zero-balance default account per existing
profile without changing existing account IDs, balances, goals, or transaction
associations.

Ordinary account deletion is restricted to accounts whose stored balance is
zero; the protected default account cannot be deleted at any balance.
Transaction account references use `ON DELETE SET NULL`, preserving transaction
history when an ordinary account is removed. Category references use `RESTRICT`,
while category deletion explicitly reassigns transactions and deletes budgets
before removing the category. Budget sections cannot be deleted while
referenced by budgets.

`Transaction.categoryId` remains nullable because transfers do not have
categories. Application writes assign every income and expense transaction to
the authenticated user's `Category.systemKey = UNCATEGORIZED` record when the
optional API input is omitted or null. The consolidated initial migration also
normalizes legacy income and expense rows with null categories without changing
amounts or account balances.

## Local setup

Docker Compose starts PostgreSQL with the development database `dwmc_api`, user
`postgres`, password `postgres`, and port `5432`. A matching example URL is:

```text
postgresql://postgres:postgres@localhost:5432/dwmc_api?schema=public
```

Do not put real credentials in committed files. You may use another local
PostgreSQL installation by changing `DATABASE_URL` in `.env`.

## Prisma client and connection

The project uses Prisma ORM 7.10.1. `prisma.config.ts` configures the schema,
migrations, seed command, and Prisma CLI database URL. It loads `.env`; an
explicit process environment value takes precedence. The Prisma schema uses
the `prisma-client` generator, which writes the generated client to
`src/generated/prisma/`. This generated directory is ignored by Git and must be
created with `npm run db:generate`. Import the Prisma client, namespace, model
types, enums, Decimal, and error classes from the generated client rather than
from `@prisma/client`.

The application and seed script share the client factory in
`src/db/create-prisma-client.ts`, which initializes `PrismaClient` with the
official `@prisma/adapter-pg` PostgreSQL driver adapter. The factory passes the
URL's PostgreSQL schema separately to the adapter and sets that schema as the
connection's `search_path`, so both Prisma models and unqualified raw SQL use
the same schema. Other connection URL options are preserved. It sets a 5-second
connection timeout and a 5-minute idle timeout; the `pg` pool maximum remains
its default. Application startup still validates `DATABASE_URL`, reuses the
development singleton, and disconnects through the existing shutdown
lifecycle. Client generation needs a `DATABASE_URL` value but does not connect
to the database.

Integration tests use a separate database named exactly `dwmc_api_test`.
The integration command must explicitly set `NODE_ENV=test`,
`DWMC_INTEGRATION_TEST=1`, and a local `DATABASE_URL` targeting this database.
It validates the URL, checks whether this database exists, creates it only when
absent, and applies committed migrations with `prisma migrate deploy`. It never
drops, resets, truncates, or modifies `dwmc_api`. The runner requires
`CREATEDB` permission for automatic initialization; otherwise create
`dwmc_api_test` with an appropriately privileged local role. The runner rejects
missing authorization, production, or remote database configurations.

## Monetary values and balances

Financial columns use PostgreSQL `Decimal(12,2)`. API monetary inputs must be
finite, within the `Decimal(12,2)` range, and have no more than two decimal
places. Numeric strings and zero where allowed remain supported.

`Account.currentBalance` is stored as `Decimal(12,2)` and can be overwritten
directly by the user. Transaction creation and updates change affected account
balances with atomic Decimal increments/decrements in the same Prisma
transaction. Transaction deletion reverses its balance effect and permanently
removes the record atomically. Account row locks serialize balance mutations
with direct account balance updates. Manual balance updates do not alter
transaction records, monthly income/expense totals, or budget spending. Budget
spending is calculated from persisted expenses in the selected UTC month.
Decimal values are converted to JSON numbers only at the response boundary.

See [Account Balance Management](account-balances.md) for calculation effects
and reporting boundaries.

`BudgetSection` is an independent user-owned group for a single budget month; it
does not reference the category `Section` model. A composite foreign key from
`Budget` to `(BudgetSection.id, userProfileId, month)` enforces matching
ownership and month in the database. The unique constraint on
`Budget(userProfileId, categoryId, month)` remains independent of budget
section organization.

## Migration workflow

`prisma/migrations` contains two migrations:

1. `20260702000000_initial`
2. `20261211120000_add_protected_default_account`

The committed history is intended for a fresh local database:

```bash
npm run db:migrate
npm run db:generate
npm run db:studio
```

For a local database that still has the previous migration history, the
consolidated initial migration is not an upgrade path. Do not run
`npm run db:reset` unless you explicitly intend to destroy local data. A
deployed or otherwise persistent database must not receive this initial
migration; introduce a separately reviewed forward migration and baselining
plan before changing such a database.

For future schema changes, edit `prisma/schema.prisma`, create and apply a
local development migration with `npm run db:migrate`, then explicitly run
`npm run db:generate` before using the updated client. Prisma 7 does not
automatically generate the client after migrations. Run `npm run db:seed`
separately when seed data is needed; migrations do not seed automatically.
Commit the schema and migration together. The protected
default-account migration is additive: it adds nullable system identity and a
per-profile unique constraint, then backfills existing profiles with a zero
balance, collision-safe account ID, and the first available `Main account`
name. It does not modify existing account records or transaction references.
CI validates code only; it does not apply migrations to deployed databases.

## Controlled hosted migration workflow

`.github/workflows/migrate-database.yml` is a separate, `workflow_dispatch`-
only operation; it is not called by CI or the Render deployment workflow.
It implements the automated preparation for
[issue #23](https://github.com/bastiegag/dwmc-api/issues/23); staging and
production acceptance remain incomplete.
Select `staging` only from the current `staging` branch and `production` only
from `main`, and provide the exact 40-character commit SHA. Before making the
environment job eligible, the workflow verifies that this SHA is the current
authorized branch tip and has a successful push-triggered `CI` run with all
three existing required jobs successful. A second verification and a full
`npm audit` run occur before the migration command receives database
credentials. The current audit findings block the credential-bearing job.

Configure separate protected GitHub Environments named `staging` and
`production`. Restrict each environment to its corresponding permanent branch;
configure required reviewers and prevent self-review for production. Do not
dispatch production until its database, backup/restore process, project
identity, Environment protection, credentials, and approval ownership have
been provisioned and independently reviewed.
The workflow grants only `contents: read` and `actions: read` where the CI
evidence lookup requires it; it grants no repository write or OIDC permission.
Migration secrets are mapped only to the final runner step after the audit,
commit checks, dependency installation, and Prisma Client generation succeed.
They are not made available to CI or Render application deployment jobs.

Each Environment requires these non-secret variables:

| Variable                         | Required value                                                     |
| -------------------------------- | ------------------------------------------------------------------ |
| `MIGRATION_ENVIRONMENT`          | Exactly `staging` or `production`, matching the GitHub Environment |
| `MIGRATION_EXPECTED_DB_HOST`     | Exact TLS hostname for that environment's Supabase Session Pooler  |
| `MIGRATION_EXPECTED_DB_NAME`     | Exact PostgreSQL database name, normally `postgres`                |
| `MIGRATION_EXPECTED_PROJECT_REF` | Exact Supabase project reference for that environment              |

Each Environment separately requires these secrets:

| Secret                   | Required value                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------ |
| `MIGRATION_DATABASE_URL` | Dedicated `dwmc_migrator.<PROJECT_REF>` Session Pooler URL, `schema=dwmc`, `sslmode=verify-full` |
| `MIGRATION_CA_CERT`      | PostgreSQL root CA certificate in PEM format                                                     |

Use the Supabase **Session Pooler** connection on port `5432`, not the
transaction pooler. Configure the migration role as the dedicated
`dwmc_migrator.<PROJECT_REF>` login for that environment and keep its schema
grants separate from the application `dwmc_runtime` role. Configure the root
certificate from the selected database provider; never use a system-wide
trust-all setting or disable hostname verification.

Do not use transaction pooling, `dwmc_runtime`, a shared staging/production
project, `sslmode=require`, a client certificate/key, or a URL-supplied schema
override. The runner configures its two PostgreSQL clients independently. Its
Node `pg` adapter receives `sslmode=verify-full` and the CA through
`sslrootcert`; the pinned `pg-connection-string` parser loads that CA and
leaves Node TLS certificate and hostname verification enabled. The Prisma
7.10.1 migration engine uses its own native TLS parser: it does not implement
the `sslrootcert`/`sslmode=verify-full` semantics used by libpq, so the CLI
receives the CA as `sslcert`, requires TLS with `sslmode=require`, and enables
certificate validation with `sslaccept=strict`. Its pinned source loads
`sslcert` as a trusted root and configures native TLS to reject invalid
certificates; the pinned `postgres-native-tls` connector supplies the database
host to native TLS, which uses it for certificate hostname validation. This is
verified against Prisma Engines
[v7.10.1's URL parser](https://github.com/prisma/prisma-engines/blob/7.10.1/quaint/src/connector/postgres/url.rs)
and
[native connector](https://github.com/prisma/prisma-engines/blob/7.10.1/quaint/src/connector/postgres/native/mod.rs),
the pinned
[postgres-native-tls source](https://github.com/prisma/rust-postgres/blob/278641fa1a08b7e7d35841342ab4426c5b063d9a/postgres-native-tls/src/lib.rs),
and [native-tls 0.2.14 documentation](https://docs.rs/native-tls/0.2.14/native_tls/struct.TlsConnector.html).
Do not pass `sslmode=require` as the operator-supplied URL setting: the
CLI-specific mapping adds it only after the input has passed the strict
`sslmode=verify-full` configuration check.

The runner also checks the connected database name, `dwmc` schema,
`dwmc_migrator` role, and negotiated TLS state before inspecting migration
history. These are source-level and local configuration checks, not a live
staging/production TLS handshake. It checks the Supabase project reference in
the environment-specific pooler username and configured TLS hostname;
PostgreSQL does not expose a generic independently queryable Supabase project
ID, so this is not a Supabase Management API verification. Review the
Environment values and connection-string project reference independently
before approval.

The runner rejects missing or altered migration history, unknown or checksum-
divergent applied migrations, failed or rolled-back migration entries,
out-of-order history, and pending SQL outside a deliberately narrow allowlist
of new enum types and nullable `ADD COLUMN` statements. It does not infer
whether a migration is performant or semantically safe, and an allowlisted
statement can still fail due to locks, dependencies, or data volume. Destructive,
data-changing, procedural, index, constraint, table-creation, and otherwise
ambiguous SQL requires a separate reviewed operator procedure. The current
`20260702000000_initial` and
`20261211120000_add_protected_default_account` migrations are not eligible for
hosted deployment: the former is a fresh-database baseline with data changes,
and the latter contains procedural/backfill and index operations. Do not
whitelist them, edit migration history, or use this workflow to baseline an
existing database.

The runner also blocks a missing or empty successful migration baseline. Prisma
`migrate status` and `migrate deploy` do not detect live schema drift, manual
changes outside migration history, or whether provider-managed objects match
the Prisma schema. The history checks are not a schema-diff or drift detector;
require a separately reviewed schema reconciliation before using a hosted
database whose schema may have changed outside committed migrations.

The runner is pinned to Prisma CLI `7.10.1`. Its status handling accepts only
the observed CLI contract: an up-to-date success, or exit code 1 with the
exact expected unapplied migration identifiers and normal deploy guidance.
An arbitrary error containing “pending” is not evidence that the database is
merely behind; divergent, failed, and otherwise unexpected output stops the
workflow.

Immediately after status preflight, the runner rechecks database identity and
the complete migration-history snapshot and refuses to deploy if either
changed. This narrows, but cannot make atomic, the interval between preflight
and Prisma's deployment process. Prisma's own advisory lock serializes
`migrate deploy` processes; it does not prevent an independent actor from
changing the database in the remaining interval. Keep migration credentials
exclusive to the reviewed workflow, prohibit concurrent manual migration
processes, and treat any detected history change or lock timeout as a stop
condition.

#### Fresh hosted database initialization and baseline

A new hosted database with no successful Prisma migration history is
intentionally rejected. It requires a separate, explicitly reviewed
initialization/baseline procedure before it can be managed by this workflow:

1. Prepare a dedicated change and operator runbook naming the exact database,
   project reference, source commit, migration files, and responsible
   approver. Review every migration's full SQL and expected data effects.
2. Rehearse the initialization on a disposable PostgreSQL database, including
   the resulting schema, constraints, indexes, enum types, grants, and any
   data/backfill assumptions. The current committed initial migrations do not
   pass this workflow's pending-SQL gate and are not approved for automatic
   hosted execution.
3. Have an authorized operator use the separately approved, environment-
   isolated procedure to apply or baseline the reviewed schema. For an
   existing schema, record a migration as applied only after independently
   proving that its complete schema and data effects already exist and that
   its checksum matches the reviewed commit. Never use `migrate resolve` as a
   shortcut for an unverified or partially applied migration.
4. Independently verify the final schema, migration checksums/history,
   database identity, role grants, and TLS before enabling routine workflow
   dispatch. Record the commit, migration identifiers, evidence, and reviewer
   approval.

This is not an instruction to run the workflow against an empty database.
The initialization/baseline procedure is not implemented or performed by this
repository workflow, and no hosted initialization has been verified.

Before dispatch, the operator must confirm a recent successful database backup
with the required retention, verify that a restore was tested against an
isolated disposable database, and confirm a recovery owner and required access.
Also confirm compatible application code and an approved forward migration.
The operator/reviewer must confirm the exact SHA and successful CI run, branch
and target environment, migration diff and expected lock/compatibility impact,
environment-specific project reference, backup timestamp/retention, and the
named recovery owner. Production dispatch additionally requires the protected
production Environment's reviewer approval; do not rely on a workflow input or
a successful staging run as production authorization.
GitHub Actions serializes runs separately by environment with cancellation
disabled. Prisma's PostgreSQL advisory migration lock remains enabled (Prisma
documents a fixed 10-second lock-acquisition timeout in its
[advisory locking guidance](https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/development-and-production#advisory-locking));
a lock timeout or
partial failure is a stop condition, not a retry signal. Never cancel an
in-progress migration to start another. The workflow never runs `migrate dev`,
`migrate reset`, `db push`, `migrate resolve`, or reverse SQL.

### Staging acceptance and recovery

For manual staging acceptance, first provision a dedicated synthetic staging
project/database and `dwmc_migrator` role; establish the protected staging
GitHub Environment and all four variables and two secrets above; verify
project-reference and TLS-hostname values independently; and rehearse backup
restore to an isolated disposable database. After the dependency and migration
history/safety blockers below are resolved, dispatch from `staging` with the
full current CI-validated SHA. Review the workflow's sanitized report and
confirm the exact commit, database identity, TLS, before/after history, and
applied IDs before separately deploying compatible application code. Use
synthetic data only. Record manual evidence; a local test or mocked runner does
not satisfy staging acceptance.

For production, provision the dedicated Supabase project, database role,
backup/restore and recovery ownership first. Configure a branch-restricted
`production` GitHub Environment with required reviewers and prevent self-review.
Do not dispatch until a production deployment and migration plan, approvals,
rollback ownership, exact main CI revision, compatibility, and restore
procedure have passed separate release review.

An automatic SQL rollback is not supported. If an execution fails, do not
cancel or rerun it, edit or resolve the failed history entry, or apply reverse
SQL. Preserve the database, use the report to identify the stage, and have an
authorized operator inspect `_prisma_migrations` and provider logs privately.
Determine whether the migration committed atomically, partially applied, or
left a failed history record. Restore from the verified backup only under the
approved recovery procedure; otherwise prepare a separately reviewed forward
repair and record the resulting history before any retry.

Use an expand-contract sequence for schema changes: add backward-compatible
nullable fields or new structures first; deploy application code that can read
both old and new representations; backfill data through a separately reviewed,
bounded, observable procedure; switch writes and verify; then remove obsolete
columns/constraints only in a later reviewed change after all old application
revisions are retired. The current allowlist does not automate backfills,
constraints, indexes, table creation, or destructive contraction steps.
Migrations that run before application deployment must remain compatible with
the currently deployed application, and the next application revision must
remain compatible with the expanded schema. Coordinate migration and app
release sequencing with the controlled release work in
[issue #24](https://github.com/bastiegag/dwmc-api/issues/24); the workflow does
not itself deploy or roll back the application.

The GitHub Actions summary records the environment, validated source SHA,
applied/pending migration identifiers before and after, database/TLS identity
verification, and final status without printing the connection URL, CA, raw
Prisma output, or database error details. On failure, preserve the database,
review the sanitized report, investigate privately with the appropriate
operator, and use a separately reviewed forward fix or recovery procedure.
Never automatically mark a failed migration applied or undo SQL.
Failures before the runner starts emit a separate sanitized preflight report
that labels database status, identity, and TLS as not queried or verified.

The workflow implementation and its local/mocked tests do not establish
hosted Environment configuration, deployed TLS, or a successful staging
migration. Staging remains unverified until maintainers configure the protected
Environment, resolve the blocking dependency audit and migration-history/safety
blockers, and record an approved live run. Coordinate migration ordering with
the future controlled release workflow in
[issue #24](https://github.com/bastiegag/dwmc-api/issues/24); production
provisioning and live approval remain separate requirements.

Successful runs are named `Migrate <environment> at <full source SHA>` so
release tooling can identify the selected source without treating a run ID or
manual confirmation as proof. The recorded negative staging run
[#51658616162](https://github.com/bastiegag/dwmc-api/actions/runs/51658616162)
passed revision/CI and locked-install validation, then failed the complete
dependency audit on the known advisories before the migration job started.
Its sanitized preflight report succeeded and GitHub skipped the entire
migration job; no migration credentials were used and no SQL ran. This is a
successful audit-gate negative test, not a successful workflow or evidence of
live Supabase TLS, database identity, migration history, or migration
execution. Staging migration acceptance remains outstanding.
