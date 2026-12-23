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

## Container packaging and Effect advisory

The production [`Dockerfile`](../Dockerfile) uses separate build,
production-dependency, and Distroless runtime stages. Prisma generation and
TypeScript compilation happen in the build stage. The production-dependency
stage installs with `--omit=dev --omit=optional`, checks the dependency tree,
and runs the production npm audit without lifecycle scripts. The final
Distroless image is owned and started by UID 65532 and contains the compiled
application, generated Prisma client, and runtime dependencies only; it has no
shell or npm. This excludes Prisma CLI, `@prisma/config`, and Effect from the
deployed runtime tree.

This is a packaging mitigation, not a dependency fix or risk acceptance.
Effect remains in the default lockfile graph through Prisma, and issue #1
remains open pending a compatible upstream fix or a separately reviewed
alternative. Keep the production dependency-tree and audit checks in the
Docker build stage, because npm is intentionally absent from the final image.
Retain evidence that no credentials or build secrets are present in image
layers or history.

The final Distroless image is scanned in CI with Trivy for OS and production
Node dependency vulnerabilities. `HIGH` and `CRITICAL` findings fail the
security gate unless a narrow, reviewed exception follows the time-bounded
process in [Production Image Security Scanning](image-security-scanning.md).
The scan also verifies that `effect`, `prisma`, `@prisma/config`, and `mysql2`
are absent from the runtime image and that it runs as UID 65532. This is
distinct from source lockfile auditing: issue #1 remains open for the
transitive Effect advisory even when the reduced runtime image excludes it.

CI retains the Trivy JSON report, immutable local image identity, and image
inspection metadata as a 30-day artifact. There is currently no Render
configuration proving that a deployed image is the exact image scanned by CI;
see [Deployment](deployment.md) and the documented
[Render verification gap](image-security-scanning.md#render-verification-gap).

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
