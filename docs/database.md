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
