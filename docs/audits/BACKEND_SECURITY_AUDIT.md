# V1 Backend Security Audit

## Audit record

- **Audited repository:** `bastiegag/dwmc-api-legacy`
- **Branch:** `refactor/api`
- **Audited commit:** [`142468822dce954254ea97cb57cce4c608715868`](https://github.com/bastiegag/dwmc-api-legacy/commit/142468822dce954254ea97cb57cce4c608715868)
- **Audit date:** 2026-12-15
- **Scope:** Read-only security review of the V1 backend, its data model, dependency tree, tests, and documented deployment boundary. Validation was run after the review and is recorded below.

Issue numbers and statuses in this report describe the legacy repository at
the time of the dated audit follow-ups. The open Effect advisory and
deployment-security work are currently tracked in new-repository
[issue #1](https://github.com/bastiegag/dwmc-api/issues/1) and
[issue #2](https://github.com/bastiegag/dwmc-api/issues/2), respectively;
their original legacy issues remain linked below for historical context.

## Executive summary

No confirmed exploitable application-code vulnerabilities or cross-user access paths were identified in the audited revision. Route-level authentication and profile-scoped repository operations are consistently applied in the reviewed features. Relationship ownership is checked in application code. The absence of database row-level security (RLS) and some same-owner foreign-key constraints is a defense-in-depth limitation, not a confirmed vulnerability.

The initial audit found two distinct dependency advisories, recorded below as
of 2026-12-15. The semver advisory was remediated on 2026-12-16; the Effect
advisory remains:

- **High:** Effect ReDoS, `GHSA-7589-6fvf-x4pw` / `CVE-2026-121707`. Effect 3.20.0 is present in the production dependency graph through Prisma. The audited application does not use the affected Effect schema-decoding functionality, but the installed dependency and actual deployment packaging require a release decision. Existing issue [#60](https://github.com/bastiegag/dwmc-api-legacy/issues/60) is open and tracks this risk; its closure must not be treated as evidence of remediation.
- **Moderate:** semver ReDoS, `GHSA-rfgr-cjwv-66j6` / `CVE-2026-137201`. semver 7.8.5 is in the development dependency tree and is absent from the production-only audit.

At the initial audit, both `npm audit` commands exited 1. After the semver
remediation below, the full and production-only audits still exit 1 for the
remaining Effect advisory. `npm run validate`, `npm run test:coverage`, and
`npm run test:integration` pass. The application has no confirmed code-level
release blocker, but **production readiness is not established**: the
repository has no production deployment configuration, database role
definition, or remote migration process.

## Architecture and security boundaries

The browser obtains an access token from Supabase Auth and sends it to the Hono API. The API validates the token using Supabase `getUser(token)`, places only the verified identity in request context, and resolves a local `UserProfile` by Supabase user ID. Business data is stored in PostgreSQL through Prisma and belongs to that profile. Supabase owns credentials, sessions, and email identity; the API owns profile data, financial persistence, authorization, validation, and calculations.

The reviewed flow is:

```text
Browser -> Supabase Auth -> access token -> Hono auth middleware
       -> verified Supabase identity -> UserProfile -> scoped services/repositories
       -> Prisma -> PostgreSQL
```

Module responsibilities and identity boundaries are described in [architecture.md](../architecture.md). The API route inventory and contract are described in [api.md](../api.md). Resource routes register authentication middleware; `/health` and `/ready` are the only public routes ([app.ts](../../src/app.ts)).

## Authentication assessment

The auth middleware requires a `Bearer ` authorization header, calls Supabase `getUser(token)`, rejects provider errors or missing users with `401`, and stores the identity returned by Supabase rather than a client-supplied user ID ([auth.middleware.ts](../../src/modules/auth/auth.middleware.ts)). Profile synchronization keys off that trusted identity.

Auth tests cover missing and malformed credentials, rejected tokens, and successful authentication ([auth.test.ts](../../src/tests/auth.test.ts)). Expired-token behavior is handled through the same Supabase validation call but does not have a distinct regression test. Revoked-session behavior is delegated to Supabase's `getUser` semantics and was not independently exercised against Supabase. Provider availability or configuration failures do not grant access; unexpected failures use the generic error handler.

Authentication establishes identity, not authorization. Resource services and repositories must still scope access to the profile associated with that identity.

## Authorization coverage matrix

All `/api/v1` routes listed below require authentication. Ownership is derived from the verified user and enforced by profile-scoped queries/writes, with ownership checks for referenced entities. Public health endpoints do not expose business records.

| Method and route                                                                 | Authentication | Ownership enforcement                                                                                | Existing regression-test coverage                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------- | -------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /health`                                                                    | Public         | No user data access                                                                                  | Health response: [health.test.ts](../../src/tests/health.test.ts)                                                                                                                                                                 |
| `GET /ready`                                                                     | Public         | Database connectivity check only                                                                     | Readiness response/failure: [readiness.test.ts](../../src/tests/readiness.test.ts)                                                                                                                                                |
| `GET /api/v1/auth/me`                                                            | Required       | Profile upsert keyed by verified Supabase ID                                                         | Missing, malformed, rejected, and valid token cases: [auth.test.ts](../../src/tests/auth.test.ts)                                                                                                                                 |
| `GET, POST /api/v1/accounts`; `GET, PATCH, DELETE /api/v1/accounts/:id`          | Required       | Account list/detail/write scoped to profile; account balance effects use profile-bound records       | Protected access, scoped list/detail/update, deletion safeguards: [accounts.test.ts](../../src/tests/accounts.test.ts)                                                                                                            |
| `GET, POST /api/v1/sections`; `GET, PATCH, DELETE /api/v1/sections/:id`          | Required       | Section queries scoped; category operations remain within profile                                    | Scoped list/detail/update and protected-entity cases: [sections.test.ts](../../src/tests/sections.test.ts)                                                                                                                        |
| `GET, POST /api/v1/categories`; `GET, PATCH, DELETE /api/v1/categories/:id`      | Required       | Category scoped; supplied section checked against profile; related transaction/budget changes scoped | Foreign section/category access and mutation cases: [categories.test.ts](../../src/tests/categories.test.ts)                                                                                                                      |
| `GET, POST /api/v1/transactions`; `GET, PATCH, DELETE /api/v1/transactions/:id`  | Required       | Transaction scoped; supplied accounts and categories checked against profile                         | Foreign references, scoped reads, balance changes, and database isolation: [transactions.test.ts](../../src/tests/transactions.test.ts), [database.integration.test.ts](../../src/integration-tests/database.integration.test.ts) |
| `GET /api/v1/transactions/overview`                                              | Required       | Filter IDs checked for ownership; aggregate query scoped                                             | Auth, foreign filter IDs, aggregate isolation: [transactions.test.ts](../../src/tests/transactions.test.ts), [database.integration.test.ts](../../src/integration-tests/database.integration.test.ts)                             |
| `GET /api/v1/summary/monthly`                                                    | Required       | Monthly transaction queries scoped to profile                                                        | Other-user transactions excluded: [monthly-summary.test.ts](../../src/tests/monthly-summary.test.ts)                                                                                                                              |
| `GET, POST /api/v1/budgets`; `GET, PATCH, DELETE /api/v1/budgets/:id`            | Required       | Budget scoped; category and budget section checked for profile and matching month                    | Foreign category/section, scoped list/detail, spending: [budgets.test.ts](../../src/tests/budgets.test.ts)                                                                                                                        |
| `GET, POST /api/v1/budget-sections`; `PATCH, DELETE /api/v1/budget-sections/:id` | Required       | List, detail, update, and delete scoped to profile                                                   | Foreign rename/delete behavior: [budget-sections.test.ts](../../src/tests/budget-sections.test.ts)                                                                                                                                |
| `GET, PATCH /api/v1/profile`                                                     | Required       | Profile resolved and updated by verified Supabase identity; only editable fields accepted            | Profile isolation and identity-field rejection: [profile.test.ts](../../src/tests/profile.test.ts)                                                                                                                                |

No cross-user read or write bypass was found in the reviewed routes, services, repositories, aggregations, or relationship lookups. Some cross-user mutation cases—particularly explicit foreign-owner `PATCH` and `DELETE` attempts across account and transaction resources—are less directly represented in regression tests than reads and foreign-reference validation. This is a test-coverage gap, not evidence of an observed authorization flaw.

## Database security assessment

PostgreSQL is accessed through Prisma. No unsafe raw-query construction was identified in the reviewed application modules; raw SQL used for locking is parameterized. Query-level ownership checks are implemented in services and repositories.

RLS is not configured. Several foreign keys (including transaction-to-account/category and category-to-section) reference resource IDs without a composite same-profile ownership constraint. The API validates these relationships before writes, and no user-accessible bypass was identified. The budget-to-budget-section relation does enforce matching profile and month in the database. Database-level same-owner constraints or RLS may be evaluated as defense in depth, but their current absence is **not classified as a confirmed vulnerability**.

The repository does not establish production database roles, grants, private networking, or separation between runtime and migration credentials. Those properties must be verified in the eventual deployment. The Prisma schema and migration behavior are documented in [database.md](../database.md); the initial consolidated migration is explicitly not a production upgrade path.

## Financial integrity assessment

Monetary inputs are validated for finite values, PostgreSQL `Decimal(12,2)` bounds, and cent precision. Transaction create/update/delete operations apply their balance effects within database transactions. Affected account rows are locked in sorted order before balance mutation. Financial integration tests cover transaction balances, rollback/concurrency behavior, ownership, and aggregate results.

The local PostgreSQL integration suite passed in this validation run. This demonstrates behavior against the isolated test database and committed migrations; it is not a production database assessment. Manual balance replacement and deletion of eligible zero-balance accounts with transaction history are documented product behavior, not identified vulnerabilities.

## API security assessment

The application applies a 1 MiB request-body limit, security response headers, configured-origin CORS, request IDs, and a generic client response for unexpected errors ([app.ts](../../src/app.ts), [error-handler.ts](../../src/shared/errors/error-handler.ts)). Request summary logs include request ID, method, path, status, and duration, but not headers or request bodies ([request-logger.ts](../../src/shared/logger/request-logger.ts)). Unhandled exceptions are logged server-side; production log access, retention, and redaction remain deployment responsibilities.

Schemas constrain request fields and values, including strict query handling for transaction aggregates. No SQL injection path was identified. Rate limiting and HTTPS enforcement are not implemented in the application and must be provided at the deployment edge. `/ready` is public and indicates database availability; it does not return database credentials or business data.

## Dependency findings

Versions and audit results below were checked on 2026-12-15 using the lockfile-installed dependency tree, `npm ls`, `npm audit`, `npm audit --omit=dev`, and the linked GitHub Security Advisories.

### Effect via Prisma

- **Installed versions:** `prisma@7.10.1`, `@prisma/client@7.10.1`, `@prisma/adapter-pg@7.10.1`, `@prisma/config@7.10.1`, `effect@3.20.0`.
- **Dependency path:** the production-only dependency tree includes `@prisma/client -> prisma -> @prisma/config -> effect`; `@prisma/config@7.10.1` declares `effect@3.20.0`.
- **Advisory:** [GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw), [CVE-2026-121707](https://nvd.nist.gov/vuln/detail/CVE-2026-121707). GitHub rates it **High** (CVSS 4.0, network attack vector, high availability impact); `npm audit` also reports **High**. Affected versions are `<=3.22.0`; patched Effect is `3.22.1`.
- **Audit record count:** the full audit reports three high package records (`effect`, `@prisma/config`, and `prisma`) for this one distinct advisory. The production-only audit reports the same three records.
- **Runtime exposure:** Effect remains in the production-only dependency graph, so a production install retaining that graph contains the vulnerable package. No application import or use of the affected `Schema.TemplateLiteral` decoding path was identified. Whether a particular production bundle can load or reach that functionality is unverified because no production packaging/deployment exists.
- **Compatible fix status:** npm's suggested `npm audit fix --force` selects `prisma@6.12.0`, a major downgrade and not an acceptable aligned Prisma 7 fix. The registry check found `prisma@7.10.1` as the latest stable Prisma 7 release and `@prisma/config@7.10.1` still pins Effect 3.20.0; versions `prisma@7.10.2` and `prisma@7.11.0` were unavailable at audit time. Effect 3.22.1 itself is patched, but upgrading it independently or overriding Prisma's pinned dependency was not attempted and requires compatibility review.
- **Historical issue tracking:** [legacy #60 — Resolve Prisma transitive Effect security vulnerability](https://github.com/bastiegag/dwmc-api-legacy/issues/60) was **OPEN** when audited. Its open status and acceptance criteria are not proof that the risk is fixed. Current tracking is open [new-repository #1](https://github.com/bastiegag/dwmc-api/issues/1).

### semver

- **Installed version:** `semver@7.8.5`, used under development dependencies via `@commitlint` and `typescript-eslint`.
- **Advisory:** [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6), [CVE-2026-137201](https://nvd.nist.gov/vuln/detail/CVE-2026-137201). GitHub rates it **Moderate** (CVSS 3.1, local attack vector, availability impact); `npm audit` also reports **Moderate**. The affected 7.x range is `>=7.0.0 <7.8.6`; patched 7.x is `7.8.6`.
- **Production exposure:** `npm audit --omit=dev` and `npm ls --omit=dev` do not include semver, so this advisory is development-tooling exposure rather than a production dependency finding in the current install configuration.
- **Initial audit status (2026-12-15):** npm reported a non-breaking fix
  available; no update had yet been applied.

#### Remediation update — 2026-12-16

- **Original resolved version:** `semver@7.8.5`.
- **Updated resolved version:** `semver@7.8.6`, the patched release.
- **Dependency paths:** one shared installation is used by
  `@commitlint/is-ignored@21.2.3` (range `^7.6.0`) and
  `@typescript-eslint/typescript-estree@8.75.0` (range `^7.7.3`). Both
  constraints accept 7.8.6. The paths remain development-only; package
  manifests and direct dependency declarations were unchanged.
- **Remediation:** `npm update semver --package-lock-only` updated only the
  semver version, tarball URL, and integrity in `package-lock.json`. No
  overrides, forced audit fixes, or broad upgrades were used.
- **Before:** `npm audit` reported four affected package records: three High
  Effect records and one Moderate semver record. `npm audit --omit=dev`
  reported three High Effect records; semver was absent.
- **After:** `npm audit` and `npm audit --omit=dev` each report only the three
  High package records for the Effect advisory. GHSA-rfgr-cjwv-66j6 is no
  longer reported; no new advisories were introduced. Both commands still
  exit 1 because Effect remains.
- **Validation:** `npm ci` passed. `npm run validate` passed with 172 tests;
  `npm run test:coverage` passed with 172 tests (88.76% statements, 69.80%
  branches, 92.07% functions, 90.86% lines); and the guarded
  `npm run test:integration` passed with 23 tests on `dwmc_api_test`. The
  report formatting check and `git diff --check` passed.
- **Remaining advisory:** Effect `3.20.0` remains in the production dependency
  graph via Prisma. Legacy issue
  [#60](https://github.com/bastiegag/dwmc-api-legacy/issues/60) remained open
  at the time of this update; current tracking is open
  [new-repository #1](https://github.com/bastiegag/dwmc-api/issues/1). This
  semver remediation does not address the Effect advisory. The technical
  evidence for the completed semver remediation is the installed
  `semver@7.8.6` and the recorded audit output above.

## Logging and privacy assessment

Application request logs omit tokens, request bodies, and query parameter values; paths are logged without query strings. The auth context contains the Supabase user ID and optional email for application use. The global error handler logs unknown exceptions server-side, so production log retention, access, and any provider/database error details need appropriate controls. No credential pattern was identified in the tracked configuration reviewed; `.env.example` uses placeholders. Docker Compose credentials are for local development only and must not be reused in production.

## Existing test coverage and validation results

Testing guidance and the isolated-database safeguards are in [testing.md](../testing.md). The integration runner validates `NODE_ENV=test`, `DWMC_INTEGRATION_TEST=1`, loopback host, and the exact `dwmc_api_test` database before generating the client or opening an administrative connection ([database-safety.ts](../../src/integration-tests/database-safety.ts), [test-integration.ts](../../scripts/test-integration.ts)). The runner creates the database if absent and applies committed migrations; it does not reset or drop it.

The integration command was run with the documented local test database target `localhost:5432/dwmc_api_test`. It reported no pending migrations. No production or unidentified database was accessed.

| Command                    | Result               | Tests / output                                                                                                          |
| -------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `npm run validate`         | **PASS, exit 0**     | Formatting, lint, typecheck, unit tests, and build passed; unit portion: 16 files, 172 tests passed.                    |
| `npm run test:coverage`    | **PASS, exit 0**     | 16 test files, 172 tests passed. Statements 88.76%; branches 69.80%; functions 92.07%; lines 90.86%.                    |
| `npm run test:integration` | **PASS, exit 0**     | 1 PostgreSQL integration test file, 23 tests passed; no pending migrations.                                             |
| `npm audit`                | **FINDINGS, exit 1** | 4 affected package records: 3 High records for the Effect advisory and 1 Moderate semver record; 2 distinct advisories. |
| `npm audit --omit=dev`     | **FINDINGS, exit 1** | 3 High package records for the single Effect advisory; semver is omitted.                                               |
| `git diff --check`         | **PASS, exit 0**     | No whitespace errors in the audit report change.                                                                        |

Coverage artifacts and generated Prisma/build files are ignored outputs and
were not committed. At the initial audit, no dependency, lockfile, application,
or schema changes were made; the later semver lockfile-only change is recorded
above.

## Production deployment requirements

Before any public deployment, require evidence of:

1. HTTPS at the edge, correct proxy/TLS/HSTS configuration, production-only secrets, and a narrowly configured allowed origin.
2. Private/TLS database connectivity, a least-privilege runtime database role, separate migration credentials, and a reviewed forward-migration/baselining plan. Do not apply the consolidated initial migration to a persistent database.
3. A documented disposition for the Effect advisory, including the deployed dependency footprint and a compatible Prisma 7 remediation plan when available.
4. Gateway rate limiting and network controls; monitoring; restricted log access and retention; tested backup/restore and rollback; and incident-response procedures.
5. Production build/startup verification and the quality/integration gates in the authorized CI or release environment.

The repository is documented as local-first and has no production hosting, production database, or automated remote migration workflow ([RELEASING.md](../RELEASING.md)). These deployment controls are unverified requirements, not findings about an existing production system.

## Prioritized recommendations and follow-up

1. **P1 — Continue current issue [#1](https://github.com/bastiegag/dwmc-api/issues/1) (recreated from [legacy #60](https://github.com/bastiegag/dwmc-api-legacy/issues/60)):** determine actual production runtime exposure for Effect, track the upstream aligned Prisma 7 fix, run audits and validation after a compatible change, and document risk acceptance if unresolved at release. Do not infer remediation from issue closure.
2. **P1 — Continue current issue [#2](https://github.com/bastiegag/dwmc-api/issues/2) (recreated from [legacy #62](https://github.com/bastiegag/dwmc-api-legacy/issues/62)):** complete deployment readiness covering TLS/origin, network isolation, runtime/migration database roles, forward migrations, rate limiting, backups/restores, logging, and incident response.
3. **P2 — Cross-user mutation regression tests:** completed in the authorization regression coverage follow-up below. Keep this as coverage hardening; the audit found no corresponding bypass.
4. **P2 — semver advisory:** update the development dependency chain to a
   patched semver version when the owning dependency permits it, then re-run
   both npm audits. This recommendation was completed with the compatible
   lockfile-only update documented above; it was not a production-only finding.
5. **Defense in depth:** consider same-owner database constraints or RLS only with an explicit design and migration plan; absence of RLS alone is not a confirmed vulnerability.

No issues other than the existing [#60](https://github.com/bastiegag/dwmc-api-legacy/issues/60) are created or reopened by this report.

## Audit limitations

- Review was limited to the audited commit and repository configuration; no production environment, hosted database, deployment secrets, or live Supabase account was accessed.
- Expired-token and revoked-session behavior was not independently exercised against Supabase; the API delegates validation to `getUser`.
- Dependency exploitability was assessed from the advisory, installed graph, and application references. No runtime exploit proof or production bundle analysis was performed.
- Validation confirms local quality and isolated PostgreSQL integration behavior only; it does not establish deployed configuration or operational readiness.

## Release readiness assessment

**Application-code security:** no confirmed exploitable vulnerability or confirmed code-level release blocker identified in the audited revision.

**Audit and local validation:** complete. The initial audit reported two
dependency advisories; the semver development advisory has since been
remediated. The Effect advisory remains, and both dependency audit commands
continue to report it.

**Production release:** **NOT READY for production approval based on this
audit alone.** Resolve or formally accept the Effect advisory for the actual
deployment footprint and verify every production deployment requirement
above. The semver advisory was development-only and has been remediated.
Cross-user mutation tests are recommended coverage work, not a confirmed
vulnerability.

## Authorization regression coverage follow-up (2026-12-16)

The authorization regression follow-up added coverage for cross-user mutations without changing
application code or the database schema. The original audit conclusion remains
unchanged: these tests address explicit coverage gaps and do not demonstrate a
previously unknown authorization vulnerability.

HTTP-boundary tests now use the two independent authenticated test identities
to verify that foreign-resource `PATCH` and `DELETE` requests are rejected.
Account coverage includes a deletable zero-balance account, balance and goal
overwrite attempts, and another user's default account. Transaction coverage
includes income, expense, and transfer updates/deletes, attempts to change
amounts, categories, accounts, and transfer endpoints, and rejected creates
using foreign account, category, or transfer destination identifiers. Category
and section update/delete attempts, foreign budget update/delete attempts,
and budget-section relationship and ownership mutations are also covered.
Tests assert the established `404 NOT_FOUND` behavior for foreign resources
and the existing `400 VALIDATION_ERROR` behavior for invalid category-section
ownership. Owner reads and mocked persisted state verify that rejected
requests leave data and balances unchanged.

The PostgreSQL integration suite adds a real-database service-level regression
using distinct user profiles and owned accounts, transactions, categories,
sections, budgets, and budget sections. It checks account updates/deletion,
transaction updates/deletion and transfer endpoints, cross-user relationship
changes and creation, and budget/category/section ownership mutations. After
each rejected operation, the test compares persisted records, ownership,
relationships, amounts, and account balances to a pre-operation snapshot. The
integration case uses the existing isolated `dwmc_api_test` safety guard; no
production database was accessed.

Validation completed successfully:

- `npm run validate`: passed, including formatting, lint, typecheck, 176 unit
  tests, and build.
- `npm run test:coverage`: passed, 176 tests. Statements: 90.20%; branches:
  71.74%; functions: 92.07%; lines: 92.23%. The previous baseline was 172
  tests with 88.76% statements, 69.80% branches, 92.07% functions, and 90.86%
  lines.
- Guarded `npm run test:integration`: passed, 24 PostgreSQL integration tests
  (previous baseline: 23).
- `git diff --check`: passed.

No confirmed authorization vulnerability was found, and no production-code,
schema, or financial-rule changes were needed. Coverage is not exhaustive:
HTTP-boundary tests use the existing mocked persistence layer, while the
real-PostgreSQL regression exercises services rather than the complete HTTP
and Supabase authentication stack. This does not independently verify hosted
authentication, deployment configuration, or every mutation permutation.

## Effect advisory and production packaging follow-up (2026-12-16)

### Current advisory and upstream fix status

The advisory remains current: [GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw) /
[CVE-2026-121707](https://nvd.nist.gov/vuln/detail/CVE-2026-121707) is rated
High by GitHub and npm. It affects Effect `<=3.22.0`; `3.22.1` is patched.
The affected `Schema.TemplateLiteral` path can cause event-loop blocking
through expensive regular-expression matching on selected non-matching
strings. The issue is an availability risk; no confidentiality or integrity
impact is identified by the advisory.

The installed aligned Prisma packages remain
`prisma@7.10.1`, `@prisma/client@7.10.1`, and
`@prisma/adapter-pg@7.10.1`; the transitive packages are
`@prisma/config@7.10.1` and `effect@3.20.0`. Registry metadata confirms
`@prisma/config@7.10.1` pins Effect exactly to `3.20.0`. Prisma 7.10.1
supports Node.js 24 and the existing adapter/client are aligned at 7.10.1.

Registry and upstream checks found no patched stable Prisma 7 release:
7.10.1 is the latest stable Prisma 7 version, while 7.10.2 and 7.11.0 are
unavailable. The aligned `7.11.0-dev.18` Prisma, Client, adapter, and config
packages exist; their Node engine declarations include Node.js 24 and that
config package pins Effect `3.22.1`. They are prereleases and are not an
acceptable remediation. Prisma's
[upstream issue #31125](https://github.com/prisma/orm/issues/31125) remains
open. The Effect fix is described in the
[3.22.1 release notes](https://github.com/Effect-TS/effect/releases/tag/effect%403.22.1)
and [upstream PR #6761](https://github.com/Effect-TS/effect/pull/6761).
`npm audit fix --force` proposes Prisma 6.12.0, an incompatible downgrade,
and was not run. No dependency change, override, or audit suppression was
applied.

### Dependency presence and practical reachability

`npm ls` confirms the path
`@prisma/client -> prisma -> @prisma/config -> effect`. Notably, a fresh
`npm ci --omit=dev` production install also installs this optional peer chain:
the install contained 176 packages and `npm audit --omit=dev` reported the
same three High package records for the one Effect advisory. Therefore,
declaring `prisma` as a development dependency alone does not remove Effect
from the production-only dependency graph.

The application runtime imports the generated Prisma Client and
`@prisma/adapter-pg`; application source does not import Effect, Prisma CLI,
or `prisma.config.ts`, and no `Schema.TemplateLiteral` use was identified in
the application. `prisma.config.ts` is loaded by CLI operations such as
`prisma generate` and migrations, where its configuration is repository- and
environment-controlled. No API request path was found that supplies input to
that configuration decoder or the advisory's affected schema functionality.
This reduces evidence of attacker-controlled runtime reachability, but does
not make the installed vulnerable package disappear or prove what an
unconfigured deployment artifact can load.

### Production dependency separation experiment

An isolated packaging check tested npm's supported
`--omit=dev --omit=optional` installation mode using the existing lockfile and
generated build output. It installed 35 packages; the resulting tree retained
`@prisma/client` and `@prisma/adapter-pg` but excluded `prisma`,
`@prisma/config`, and Effect. `npm audit --omit=dev --omit=optional`
reported zero vulnerabilities. The copied production build started with
placeholder, loopback-only configuration and returned `{"data":{"status":"ok"}}`
from `/health`.

This demonstrates a possible packaging control, not a deployed mitigation.
The smoke test did not make a database connection or exercise financial
routes; the production build must be generated in a trusted build stage
before the CLI is omitted. No hosting provider or deployment artifact is
configured in this repository. Any adoption must verify the selected host's
install/prune behavior, generated-client inclusion, runtime database access,
and separate trusted migration execution tracked in current
[issue #2](https://github.com/bastiegag/dwmc-api/issues/2), recreated from
[legacy #62](https://github.com/bastiegag/dwmc-api-legacy/issues/62). Do not treat
`--omit=optional` as implemented or as project-owner risk acceptance.

### Validation and release decision

For comparison, a fresh standard production-only install reproduced all
three High audit records; the tested optional-dependency omission removed
them from that isolated package. The full and production-only audits of the
repository dependency graph still exit 1 because Effect remains. Other
`npm outdated` results concern unrelated packages; the latest stable Prisma 7
remains 7.10.1. The latest full regression validation remains 176 unit tests
and 24 guarded PostgreSQL integration tests, with 90.20% statements, 71.74%
branches, 92.07% functions, and 92.23% lines. No application, schema, or
dependency files were changed in this follow-up; the isolated startup test
covers only the production package smoke path described above.

**Current release readiness: NOT READY for production approval based on this
advisory assessment alone.** No supported compatible stable Prisma 7
remediation is available, and no production environment has adopted or
verified the packaging mitigation. Keep current issue
[#1](https://github.com/bastiegag/dwmc-api/issues/1) open (recreated from
[legacy #60](https://github.com/bastiegag/dwmc-api-legacy/issues/60)), retain
the production security gate, and revisit when Prisma publishes
an aligned stable patched release or the deployment owner verifies and
formally dispositions the production package boundary. No residual risk is
accepted by this report.
