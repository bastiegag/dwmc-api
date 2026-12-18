# Copilot Instructions for `dwmc-api`

## Project Overview

`dwmc-api` is the Hono/TypeScript backend for Dude, Where's My Cash?. It owns persistence, authorization, validation, financial calculations, and the `/api/v1` contract. The companion [dwmc-client](https://github.com/bastiegag/dwmc-client) repository
consumes this API; cross-repository changes must be coordinated.

## Documentation Hierarchy

Consult documentation in this order before making design decisions:

1. [Development](../docs/development.md) for local workflow and feature guidance.
2. [Architecture](../docs/architecture.md) and [Domain Model](../docs/domain.md)
   for responsibilities and business concepts.
3. [API Design](../docs/api.md), [Database](../docs/database.md), and
   [Security Model](../docs/security.md) for contracts, persistence, and
   authorization boundaries.
4. [Testing](../docs/testing.md) and [Releasing](../docs/RELEASING.md) when
   changes affect those areas.
5. ADRs, when present, for decisions that constrain implementation.
6. [README](../README.md) and package scripts for setup and repository
   orientation.

For cross-repository work, also consult the relevant
[frontend architecture](https://github.com/bastiegag/dwmc-client/blob/main/docs/architecture.md),
[frontend API guidance](https://github.com/bastiegag/dwmc-client/blob/main/docs/api.md),
and [frontend testing guidance](https://github.com/bastiegag/dwmc-client/blob/main/docs/testing.md).
The roadmap is context, not a specification: do not implement planned work
without confirmed scope.

## Database Migration Safety

- Use `prisma migrate dev`, `prisma db push`, and `prisma migrate reset` only for local development.
- Always commit the Prisma migration together with the matching `schema.prisma` change.
- GitHub Actions validates code only; migrations are created and applied locally.
- Use only explicitly identified local/test database URLs for local workflows;
  never hardcode or print credentials. Production database changes require a
  reviewed deployment and migration plan.

## Development Expectations

- Inspect the nearest existing module, route, service, repository, schema, and tests before adding a pattern.
- Follow the documented architecture and module boundaries; prefer consistency over cleverness.
- Keep routes thin, schemas responsible for input validation, services responsible for business rules and serialization, repositories responsible for Prisma access, and shared code genuinely cross-cutting.
- Keep frontend and backend changes aligned. Verify request/response shapes, authentication, ownership, dates, money, and downstream effects in both repositories.
- Avoid unrelated refactors, duplicate business logic, unnecessary abstractions, and breaking API changes.

## Documentation Expectations

Update the relevant documentation in the same task whenever code changes affect architecture, API contracts, business rules, database behavior, engineering workflow, developer conventions, testing, release behavior, or roadmap status. Link to the canonical document instead of duplicating its content. Never leave documentation describing behavior that the implementation no longer provides.

## Engineering Expectations

Preserve backend ownership and authorization boundaries. Keep financial calculations authoritative in services, persistence isolated in repositories, and public response behavior consistent with the API documentation and tests. Prefer small, comprehensible changes that fit the codebase over speculative generalization.

## Code Generation Rules

- Read existing code, schemas, tests, and relevant documentation first.
- Match local naming, module layout, formatting, and error/response conventions.
- Modify existing code when appropriate instead of rewriting working paths.
- Minimize breaking changes; use an explicit migration strategy for incompatible contracts.
- Add meaningful regression coverage at the HTTP boundary where practical.
- For schema changes, create the required Prisma migration, regenerate the client, and document migration implications.

## Feature Development

For a new feature, consult the Development guide, relevant backend and
frontend architecture, the API/domain/database documentation, and the testing
guidance. Implement backend and frontend contract changes together when
needed, then update tests and affected documentation. Verify ownership
isolation, validation, deletion behavior, month boundaries, money calculations,
and response envelopes.

## Engineering Audits

Before considering a feature complete, evaluate implementation against the
documented standards, inspect integration and cross-feature effects, and
report evidence-based findings using the relevant severity levels. For
security work, use the scope and limitations in the
[Backend Security Audit](../docs/audits/BACKEND_SECURITY_AUDIT.md). For
cross-repository frontend audits, consult the
[frontend Engineering Audit Playbook](https://github.com/bastiegag/dwmc-client/blob/main/docs/engineering-audit-playbook.md).

## General Rules

Copilot must not invent undocumented requirements, duplicate project documentation, introduce architectural patterns without justification, ignore existing conventions, weaken authorization, expose secrets, or leave implementation and documentation inconsistent. When documentation and assumptions conflict, inspect the code and tests, identify the discrepancy, and update the appropriate source and documentation together.
