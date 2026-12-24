# Security Model

This document describes implemented application controls and distinguishes
them from open hardening work and deployment requirements that have not been
verified. It is not a production security certification.

## Current assessment

The read-only [Backend Security Audit](audits/BACKEND_SECURITY_AUDIT.md)
reviewed
[`142468822dce954254ea97cb57cce4c608715868`](https://github.com/bastiegag/dwmc-api-legacy/commit/142468822dce954254ea97cb57cce4c608715868)
on 2026-12-15 and its 2026-12-16 follow-ups. It found no confirmed exploitable
application-code vulnerability or cross-user access path in the reviewed
scope. This finding is limited to that audited revision and evidence; it does
not establish that every deployment requirement is met.

| Classification                           | Current evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Confirmed application-code vulnerability | None identified in the audited scope.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Vulnerable dependency                    | Effect `3.20.0` remains in the default dependency graph through Prisma and is covered by High advisory [GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw). Current tracking is open [issue #1](https://github.com/bastiegag/dwmc-api/issues/1), recreated from [legacy issue #60](https://github.com/bastiegag/dwmc-api-legacy/issues/60). A local reduced-runtime packaging test excluded the chain, but this is not configured for deployment and does not establish that the dependency is unexploitable. |
| Resolved dependency advisory             | `semver@7.8.6` is the patched version in the development dependency tree for [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6). It is not in the production-only tree. The installed version and audit results recorded in the audit establish remediation.                                                                                                                                                                                                                                                 |
| Defense-in-depth gap                     | PostgreSQL RLS is not configured, and most same-owner relationships are validated by services rather than composite database constraints. This was not shown to permit an authorization bypass and is not classified as a confirmed vulnerability.                                                                                                                                                                                                                                                                                 |
| Unverified deployment requirement        | No production host, database role/grant model, TLS edge, remote migration process, rate limiting, backup/restore process, monitoring, or production log-retention policy is configured in this repository.                                                                                                                                                                                                                                                                                                                         |

Fresh installs confirm that `npm audit` and `npm audit --omit=dev` both exit
non-zero for the Effect advisory. Three package records (`effect`,
`@prisma/config`, and `prisma`) correspond to that one advisory. A local
runtime-packaging test built the application first, then installed with
`npm ci --omit=dev --omit=optional`. The compiled generated Prisma Client and
PostgreSQL adapter remained importable, while `prisma`, `@prisma/config`, and
Effect were absent; the install audit reported zero vulnerabilities, and
`/health` and `/ready` succeeded against the isolated local
`dwmc_api_test` database. A standard `npm ci --omit=dev` still includes the
optional `prisma@*` peer declared by `@prisma/client@7.10.1`, bringing in the
CLI/config/Effect chain; `--omit=optional` is needed to omit it. This
alternative packaging mode is not configured or
verified on a deployment host, does not resolve the default dependency graph,
and is not a remediation or risk acceptance. No conclusion that the advisory
is unexploitable follows from the absence of an identified application call
path. Keep issue #1 open pending a compatible upstream fix or a separately
verified and formally dispositioned deployment boundary.

The hosted migration workflow audits the complete lockfile dependency tree
before any migration credential is injected and fails closed on any audit
finding. The migration runner currently resolves `prisma@7.10.1`,
`@prisma/config@7.10.1`, `effect@3.20.0`, and `mysql2@3.24.4`; a fresh full
`npm audit` reports four High advisory package records, including the tracked
Effect finding and the mysql2 SQL-injection advisory
[GHSA-f763-mv98-7rv9](https://github.com/advisories/GHSA-f763-mv98-7rv9).
`npm audit --omit=dev` does not remove these findings, while omitting optional
dependencies excludes the Prisma CLI needed to run migrations and is not an
acceptable audit for this workflow. No finding is suppressed or overridden.
The npm registry currently lists `7.10.1` as the latest stable Prisma 7
release for `prisma`, `@prisma/client`, and `@prisma/adapter-pg`. That release
pins `effect@3.20.0` through `@prisma/config@7.10.1` and `mysql2@3.24.4`
directly. The Effect advisory affects versions through `3.22.0` and is fixed
in `3.22.1`; the mysql2 advisory affects versions through `3.24.6` and is
fixed in `3.25.0`. Neither patched leaf version is selected by the latest
stable Prisma 7 dependency tree. The fresh audit reports four High package
records across those two advisories and zero Critical findings. npm offers
`prisma@8.0.1` as a remediation, which is a major upgrade and is not compatible
with the instruction to keep this migration runner on Prisma 7. No compatible
patched Prisma 7 release was available in this registry check; no downgrade,
override, suppression, or Prisma 8 upgrade has been applied. The complete
audit therefore remains a blocking gate before the migration workflow can
receive database credentials. Track upstream status and the required
revalidation in [issue #1](https://github.com/bastiegag/dwmc-api/issues/1).

## Authentication and authorization

Supabase Auth issues bearer tokens. The API validates each token with
`supabase.auth.getUser(token)` and derives the local profile from the returned
identity. It does not accept a client-supplied profile ID as authority.
Passwords, sessions, signup, and email recovery belong to Supabase Auth.

All current `/api/v1` resource routes require authentication. Resource reads
and writes are scoped to the resolved `UserProfile.id`, and services validate
ownership of referenced accounts, categories, sections, and budget sections.
Frontend route guards are a UX measure, not backend authorization.

The frontend Signup feature flag is also only a UI control. Public registration
must be disabled or otherwise restricted in the Supabase project settings
before a private or production deployment; test existing sign-in and recovery
flows after applying that setting.

## Database boundaries

Prisma queries use profile-scoped filters, and the reviewed raw SQL uses
parameterized values. PostgreSQL foreign keys enforce profile ownership
references and the composite owner/month relation between budgets and budget
sections. Several other relationships do not include the profile ID in their
database foreign key, so service-level ownership validation remains essential.

No RLS policies are present. The audit found no user-accessible bypass through
the application, so the absence of RLS is a defense-in-depth consideration,
not a confirmed vulnerability. Evaluate database constraints or RLS only with
a concrete threat model and migration plan; do not weaken existing service
authorization.

## HTTP controls and privacy

The application currently:

- caps request bodies at 1 MiB;
- applies Hono secure response headers;
- allows the configured `APP_ORIGIN` via CORS;
- assigns request IDs and logs method, path, status, and duration;
- applies bounded, in-process fixed-window rate limits to non-health API
  traffic, returning the standard `RATE_LIMITED` error envelope with HTTP 429,
  `Retry-After`, and `X-RateLimit-*` headers;
- avoids logging request bodies, authorization headers, and query values;
- returns generic error details for unexpected failures.

Rate-limit identities are the verified Supabase user ID after authentication.
Before authentication, traffic uses one conservative anonymous bucket;
`X-Forwarded-For`, `CF-Connecting-IP`, and other client-provided forwarding
headers are ignored because this application has no verified proxy identity
metadata. This prevents trivial header spoofing at the cost of sharing the
anonymous quota behind a NAT or proxy. Rate-limit events log only request ID,
route metadata, identity type, limit, and retry duration.

The default groups are 10 authentication requests, 30 expensive reads, 60
mutations, and 120 ordinary reads per user per 60-second window. Anonymous
traffic has a separate 300-request per-window bucket. Values are configurable
through the `RATE_LIMIT_*` environment variables. `GET /health` and
`GET /ready` are public and unrestricted; readiness reports database
connectivity only.

This limiter is bounded by `RATE_LIMIT_MAX_KEYS`, but it is local to one
application process. Entries and counters are lost on restart, and multiple
Render instances do not share enforcement. Distributed or edge-level
protection remains deployment hardening tracked with
[issue #2](https://github.com/bastiegag/dwmc-api/issues/2).

HTTPS/TLS termination, network restrictions, log access and retention, and
monitoring remain deployment responsibilities.

Use the Supabase publishable anon key for this backend configuration. Never
place a Supabase service-role key, production database credential, or other
secret in source control, client-visible configuration, or logs. `.env.example`
contains placeholders; `.env` is local-only.

## Native Render security responsibilities

Production runs as a native Node.js 24 Render service. The
[`build:render` script](../scripts/build-render.mjs) performs Prisma
generation, TypeScript compilation, a clean production-only dependency
installation, dependency isolation checks, and a blocking production
`npm audit`. This preserves the absence of `effect`, `mysql2`, Prisma CLI, and
`@prisma/config` from the runtime dependency tree without claiming that the
default lockfile advisory is fixed.

Render is responsible for host and runtime patching, TLS termination and
network policy, service secrets, log access and retention, monitoring, and
deployment artifact integrity. The application remains responsible for
environment validation, PostgreSQL TLS settings, authentication and
authorization, rate limiting, health/readiness, and graceful shutdown.

The former Distroless image and Trivy exception were removed after native
staging acceptance. The `libc6` finding identified for that historical image
was not fixed; its image-scanning exception is no longer applicable. Issue #13
is therefore reconciled as obsolete container-scanning scope, while issue #1
remains open for the Prisma transitive dependency advisory and issue #2
retains the remaining deployment-security work.

GitHub Actions now orchestrates Render deployments without exposing deployment
credentials to pull-request workflows. The workflow accepts only successful
push CI runs, verifies required job results and the current branch tip, uses
environment-scoped credentials, and checks the requested commit after Render
deployment. Production is manual and restricted to validated `main` commits.
Render rebuilds the selected commit, so CI does not provide byte-for-byte
artifact identity; the deployment summary records this limitation.

## Production verification

Production security requirements are not yet verified. Before exposing a
deployment, complete the hosting-neutral checklist in
[Production Deployment](deployment.md) and track deployment work in
[issue #2](https://github.com/bastiegag/dwmc-api/issues/2), recreated from
[legacy issue #62](https://github.com/bastiegag/dwmc-api-legacy/issues/62).
In particular,
verify TLS, exact CORS origin, private/encrypted database access, least-
privilege and separate runtime/migration credentials, safe migration and
rollback procedures, backups and restoration, rate limiting, monitoring,
logging and retention, Signup restrictions, and exposed build artifacts.

See the dated [audit report](audits/BACKEND_SECURITY_AUDIT.md) for the full
authorization matrix, dependency evidence, test coverage, limitations, and
release-readiness assessment.

Cross-user staging verification, including the resource inventory, guarded
HTTP integration test, two-account procedure, and current deployment
limitation, is documented in
[Staging Cross-User Isolation Verification](staging-cross-user-isolation.md).
