# Production PostgreSQL First-Time Initialization

## Status and scope

**Prepared for independent review; not approved or authorized for execution.**
This is a controlled runbook for initializing an empty DWMC production
database. It is not a migration dispatch, a production-readiness claim, or
permission to run SQL. Do not use it to baseline an existing application
database.

No Supabase project, hosted database, production credential, or local `.env`
file was accessed to prepare or rehearse this runbook.

The maintainer reported that a separate production Supabase project was
created, public signup and the Data API were disabled, production Auth
redirects were configured, and the database CA certificate was downloaded.
A read-only check was also reported to show no `dwmc` schema, no DWMC roles,
and zero tables in `public`. These are **maintainer-reported, independently
unverified observations**. Repeat the checks against the independently
confirmed target before taking any action. They do not prove that every
schema is empty or that the project/database identity is correct.

## Required target and approvals

Do not begin until every placeholder is independently resolved and recorded.
Do not infer a project reference or approver from an unverified connection
string, issue, or maintainer report.

| Required record                            | Value required before approval                               |
| ------------------------------------------ | ------------------------------------------------------------ |
| Supabase production project reference      | `[PRODUCTION_PROJECT_REF — independently confirm]`           |
| Session Pooler TLS hostname and port       | `[PRODUCTION_POOLER_HOST]:5432 — independently confirm`      |
| Database name                              | `postgres`, verified on the live connection                  |
| Schema                                     | `dwmc`                                                       |
| Migration source revision reviewed here    | `467667a8eb241aa35775e42a77cdd75cf88fdb9e`                   |
| Database owner / bootstrap operator        | `[NAMED DATABASE OWNER — independently confirm]`             |
| Independent production approver            | `[NAMED APPROVER — independently confirm]`                   |
| Separate execution authorization           | `[APPROVAL RECORD / CHANGE ID — required]`                   |
| Recovery owner and backup/restore evidence | `[NAMED OWNER, BACKUP ID/TIME, RESTORE TEST]`                |
| TLS evidence                               | `[CA provenance/fingerprint, hostname, verified TLS result]` |

The maintainer must explicitly approve the exact project, database, source
revision, migration effects, recovery plan, and execution window. A second,
independent authorized reviewer must approve the same recorded details.
Opening or merging this documentation PR is not execution approval. The
production GitHub Environment must also be branch-restricted to `main`, require
independent reviewers, and prohibit self-review before a future workflow
operation. Approval and execution must be separate recorded steps.

## Reviewed migration manifest

The SQL below was reviewed at source commit
`467667a8eb241aa35775e42a77cdd75cf88fdb9e` (`feat(release): add read-only
backend release preview`). Checksums are SHA-256 of each committed
`migration.sql` file. Recalculate and compare them to the exact authorized
execution checkout; do not edit or regenerate these files.

| Migration ID                                   | SHA-256                                                            | Expected effects                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20260702000000_initial`                       | `26256756dd0ff87a3b402a91221ec047861778f9bf8d83b8d29d505b03f66dc7` | Creates enum types `SystemSectionKey` (`OTHER`), `SystemCategoryKey` (`UNCATEGORIZED`), and `TransactionType` (`INCOME`, `EXPENSE`, `TRANSFER`); creates seven tables (`UserProfile`, `Section`, `Category`, `Account`, `Transaction`, `Budget`, `BudgetSection`); creates 25 indexes (primary/unique and query indexes); and adds 13 foreign keys with their declared `CASCADE`, `RESTRICT`, and `SET NULL` behavior. All model IDs are `TEXT`; monetary fields use `DECIMAL(12,2)`. Its final `UPDATE` fills a null transaction category with that profile's `UNCATEGORIZED` category for income/expense rows only. On an empty database there are no application rows to update. It does not seed profiles or other data. |
| `20261211120000_add_protected_default_account` | `8ce96baf188c230880bcd4969bba381f60f7dcd9b7f1064efee1e9f392dc1f49` | Creates enum `SystemAccountKey` (`DEFAULT`), adds nullable `Account.systemKey`, adds unique index `Account_userProfileId_systemKey_key`, and runs a procedural backfill. It creates one zero-balance default account for each profile without one, using `Main account` (or the first available numeric suffix), a collision-safe deterministic ID, `primary` color, and `wallet` icon. On a truly empty database there are no profiles and this inserts no rows. Existing accounts and transaction references are not changed.                                                                                                                                                                                              |

The first migration's 25 indexes comprise the unique `UserProfile.authUserId`;
the Section, Category, Account, Budget, and BudgetSection per-profile unique
indexes and lookup indexes; and Transaction indexes on profile, account,
transfer accounts, category, date, and type. Its foreign keys cascade profile
deletion, restrict section/category/budget-section relationships as declared,
and set deleted account references on transactions to null. Review the
committed SQL itself for the exact names and definitions; this summary is not a
replacement for checksum verification.

These are fresh-schema migrations, not a safe upgrade or a verified baseline
for an existing database. They are not eligible for the routine hosted
migration workflow:

- The workflow requires a nonempty successful migration baseline and rejects
  an empty `_prisma_migrations` history.
- Its pending-SQL allowlist accepts only narrowly matched enum creation and
  nullable column additions. The initial migration includes table/index/
  constraint creation and a data-changing `UPDATE`; the second includes an
  index and procedural `DO` backfill. Both fail that gate.
- The workflow's complete dependency audit currently fails before database
  credentials are made available.

Do not add these statements to the allowlist, mark them applied with
`migrate resolve`, bypass the audit, or substitute a direct credential-bearing
`prisma migrate deploy` or `psql` invocation. A separately reviewed,
environment-isolated initialization mechanism and resolved audit prerequisites
are required. The current production workflow is not an approved route for
these migrations.

## Preconditions and stop conditions

Before any authorized execution:

1. Independently verify the exact project reference, Session Pooler hostname,
   port, database name, connected database owner, and intended schema name
   `dwmc`. Confirm `to_regnamespace('dwmc') IS NULL`; if the schema already
   exists, stop and review rather than adopting it. Confirm that no DWMC
   application objects exist in any schema, no DWMC-related roles exist
   (including `dwmc_migrator` and `dwmc_runtime`), and no DWMC migration
   history exists. Inventory all non-system schemas and their objects,
   including any `_prisma_migrations` relation in any schema, and distinguish
   DWMC history from provider-owned migration metadata.
   Specifically confirm `to_regclass('dwmc._prisma_migrations') IS NULL`
   before initialization. A fresh Supabase project is not expected to have no
   database objects: provider-managed schemas and objects, including those in
   `auth` and `storage`, may be present and are not required to be absent.
   Record and distinguish expected provider-managed objects from unexpected
   application objects, but do not assume an object is safe merely because it
   is in a managed schema. Verify each relevant object's ownership, origin,
   and purpose. Stop if any DWMC object or role already exists, an unexpected
   application object is found, or ownership, origin, or purpose is unclear.
   Never modify or remove provider-managed objects.
2. Verify the CA certificate through a trusted provider channel and connect
   only with `sslmode=verify-full` and that CA. Verify the connected hostname,
   database name, and TLS state before executing SQL. Do not use a transaction
   pooler, `sslmode=require`, disabled certificate checks, or an unverified
   SQL Editor connection.
3. Record a recent database backup and its retention, and evidence of a
   successful restore rehearsal into an isolated disposable database. Name the
   recovery owner, restoration authority, and recovery procedure. An empty
   initial database does not waive backup/recovery evidence.
4. Independently reconfirm Auth signup restrictions, disabled Data API, and
   exact production redirect origins. These currently have only the
   maintainer-reported status above.
5. Confirm the reviewed migration source commit, both migration IDs and
   checksums, compatible application revision, protected `production`
   Environment, audit status, and separate manual approvals. If any value is
   missing or any check is ambiguous, stop.

No credential may be placed in shell history, source control, logs, or an
application deployment. Use the dedicated Supabase Session Pooler on port
`5432`; verify its exact hostname and project reference independently. The
Prisma migration and runtime URLs must each select `schema=dwmc`,
`sslmode=verify-full`, and the verified CA. Keep `dwmc_migrator` and
`dwmc_runtime` credentials separate and in distinct secret entries. Do not
expose the runtime credential until all final grant checks pass.

## Role and schema sequence

The following is an execution outline only. It must remain blocked until the
preconditions, dependency gate, migration-safety gate, and separate approvals
above are satisfied.

1. **Bootstrap as the database owner.** Using a verified TLS connection to
   exactly the approved `postgres` database, run
   [`supabase-provision-database.sql`](../scripts/supabase-provision-database.sql)
   with `ON_ERROR_STOP`. The connected role must own the database and have
   `CREATEROLE`. The script creates missing `dwmc_migrator` and `dwmc_runtime`
   roles with restricted attributes, validates existing roles/memberships,
   resets database grants to `CONNECT`, and temporarily grants database
   `CREATE` to `dwmc_migrator` only while `dwmc` does not exist. It does not set
   passwords or alter existing roles. Set the migrator credential through the
   approved secret-management process only when needed; never put it in SQL
   files. Do not set, distribute, or expose a runtime credential until all
   post-migration checks below pass.
2. **Create the schema as `dwmc_migrator`.** On a separate verified TLS
   connection, run
   [`supabase-provision-schema.sql`](../scripts/supabase-provision-schema.sql)
   with `ON_ERROR_STOP`. It creates `dwmc` owned by `dwmc_migrator`, removes
   `PUBLIC` and runtime privileges on current objects, grants runtime schema
   `USAGE`, and configures default object grants. The migrator owns application
   objects. The runtime role is not a schema owner and must not receive
   `CREATE`.
3. **Immediately remove temporary database `CREATE`.** As the database owner,
   rerun `supabase-provision-database.sql` only after verifying `dwmc` is
   owned by `dwmc_migrator`. The script then revokes database `CREATE` from
   the migrator while retaining database `CONNECT`. Verify
   `has_database_privilege('dwmc_migrator', current_database(), 'CREATE')`
   is false before any migration operation.
4. **Pre-migration verification.** Before the separate migration step, confirm
   both roles have no elevated attributes or memberships; `dwmc` is owned by
   `dwmc_migrator`; the migrator no longer has database `CREATE`; and runtime
   has database `CONNECT` and schema `USAGE`, but no database/schema `CREATE`.
   Confirm `to_regclass('dwmc._prisma_migrations') IS NULL`. Because this
   table does not exist yet, do not run table-privilege checks or queries
   against it. Audit effective privileges on `public` and Supabase-managed
   schemas separately; the scripts do not revoke global Supabase grants.
5. **Do not migrate or start the application under the current blockers.**
   Both committed migrations are rejected by the routine pending-SQL gate,
   and the complete dependency audit is red. A future, separately approved
   initialization must use an approved mechanism that records the actual
   migration history, checksums, final schema, and data effects.
6. **Post-migration verification, only after separate authorization.** After
   the approved initialization creates `dwmc._prisma_migrations`, rerun
   `supabase-provision-schema.sql` as `dwmc_migrator` to revoke
   `PUBLIC`/runtime access to the migration table. Then verify that its
   migration IDs and checksums match the reviewed manifest, every expected
   row has `finished_at` set and `rolled_back_at` null, and there are no
   unknown or failed entries. Confirm `dwmc_runtime` has no effective
   `SELECT`, `INSERT`, `UPDATE`, or `DELETE` privilege on the table, and that
   its ACL grants none of those privileges to `PUBLIC`. Do not run these
   table-specific privilege checks before the table exists. Keep runtime
   credentials unavailable until the history, checksums, schema, and both
   runtime/`PUBLIC` access checks pass; do not start the application before
   then.

### Safe stop if schema creation fails

The schema script is transactional. If it fails before temporary database
`CREATE` has been removed:

1. Stop immediately. Do not rerun the bootstrap script: while `dwmc` is absent,
   it grants database `CREATE` again.
2. Close the failed migrator connection so its aborted transaction is rolled
   back. Do not retry schema creation or attempt ad hoc cleanup.
3. Reconnect as the independently verified database owner to the same exact
   database over verified TLS. Explicitly execute
   `REVOKE CREATE ON DATABASE "<EXACT_DATABASE_NAME>" FROM dwmc_migrator;`
   after substituting and validating the exact database identifier. Confirm
   `has_database_privilege(...)` returns false.
4. Inspect whether `dwmc` or any partial objects exist, check ownership and
   grants, preserve logs without secrets, and notify the named approver and
   recovery owner. Resume only under a new, separately approved recovery/
   execution decision.

Do not drop a schema, role, database, or migration history as failure cleanup.
The temporary privilege is removed explicitly even if schema creation never
completed.

## Local rehearsal and evidence

On 2026-12-29, the role/schema scripts were rehearsed using PostgreSQL 18.6
from a newly initialized, disposable local cluster with synthetic role
passwords and two synthetic databases. No existing local database, `.env`,
hosted database, or production credential was used.

**Actually verified:** the database bootstrap role checks and temporary grant;
schema ownership by `dwmc_migrator`; immediate removal of database `CREATE`
after schema creation; runtime `CONNECT`/schema `USAGE` without database or
schema `CREATE`; synthetic enum, table, index, constraint, sequence, and
default grants; runtime CRUD on a synthetic ordinary table; denial of runtime
DDL; denial of runtime access to a synthetic `_prisma_migrations` table after
the schema grant script was rerun; and the safe-stop path in a second fresh
database where schema creation was forced to fail before explicit revocation.

**Not verified:** neither committed migration was applied. Therefore the
committed schema's real tables, indexes, constraints, enum types, backfill,
Prisma migration history, or runtime behavior against those objects were not
rehearsed. The synthetic tables and synthetic `_prisma_migrations` table are
grant fixtures only; they are not evidence of a successful Prisma migration.
Applying the migrations is blocked by the current full dependency audit and
must not be simulated by bypassing that gate.

The rehearsal also found that, on PostgreSQL 18.6, rerunning the schema grant
script removed the runtime role's explicit `USAGE`/`SELECT` on a synthetic
identity sequence because the script's existing-sequence loop did not return
that identity sequence from `information_schema.sequences`. An identity-backed
insert still succeeded, but direct sequence access was denied. The reviewed
DWMC migrations create no sequences (all IDs are text), so this is not an
observed production defect; however, do not rely on identity-sequence
privileges without a separately reviewed provisioning-script correction or
verified grant procedure. This runbook does not change the provisioning
scripts.

## Current audit and outstanding authorization

The full `npm audit` was rechecked on 2026-12-29 against the reviewed lockfile:
four High package records and zero Critical findings. The records are
`effect` (`GHSA-7589-6fvf-x4pw`), `@prisma/config` and `prisma` through that
dependency, and `mysql2` (`GHSA-f763-mv98-7rv9`). The installed migration
tooling resolves Prisma and `@prisma/config` 7.10.1, Effect 3.20.0, and mysql2
3.24.4. The exact runtime-only command used by the native build,
`npm audit --omit=dev --omit=optional`, reported zero vulnerabilities. That
runtime result does not audit the migration CLI dependency tree and does not
satisfy or override the migration workflow's full-audit gate.

The migration workflow runs full `npm audit` before making credentials
available and repeats it in the migration job. With the current audit
findings, the workflow must stop before any credential-bearing migration step.
The workflow also rejects an empty migration history and both pending
migrations fail its conservative SQL allowlist. Do not dispatch, invoke Prisma
migration commands with hosted credentials, use direct hosted SQL for the
migrations, suppress advisories, or edit history to get past these gates.

Before any hosted execution, the maintainers must separately:

- Resolve and recheck the complete migration-tooling audit without suppressing
  or bypassing findings.
- Approve an initialization path that safely handles this empty-database
  baseline without weakening the routine migration gate.
- Independently confirm the production project reference, TLS hostname and
  CA, exact database identity, roles, schema emptiness, and protected
  `production` Environment.
- Provide backup/restore evidence, a named recovery owner, and compatibility
  evidence for the application revision.
- Record the exact authorized source SHA and recomputed migration checksums,
  obtain the production owner's explicit approval and independent reviewer
  approval, and authorize a separate execution step.
- After that separately authorized step, independently verify schema,
  migration history and checksums, role grants, TLS, and sanitized execution
  evidence before exposing the runtime credential.

References: `Refs #2`, `Refs #23`, `Refs #1`. These references do not close or
resolve any issue.
