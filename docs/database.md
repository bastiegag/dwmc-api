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

`Section.systemKey` and `Category.systemKey` identify the protected per-user
`Other` and `Uncategorized` defaults. They are unique per user and provisioned
transactionally when a profile is created or loaded. Their display properties
can be changed, but their system identities and ownership cannot; they cannot
be deleted through the API. The default category must remain in the default
section. Deleting a section moves its categories into `Other`; deleting a
category reassigns its transactions to `Uncategorized` and deletes its budgets
atomically.

Account deletion is restricted to accounts whose stored balance is zero.
Transaction account references use `ON DELETE SET NULL`, preserving transaction
history when an account is removed. Category references use `RESTRICT`, while
category deletion explicitly reassigns transactions and deletes budgets before
removing the category. Budget sections cannot be deleted while referenced by
budgets.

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

`prisma/migrations` contains one initial migration generated from the current
schema. It is intended for a fresh local database:

```bash
npm run db:generate
npm run db:migrate
npm run db:studio
```

For a local database that still has the previous migration history, the
consolidated initial migration is not an upgrade path. Do not run
`npm run db:reset` unless you explicitly intend to destroy local data. A
deployed or otherwise persistent database must not receive this initial
migration; introduce a separately reviewed forward migration and baselining
plan before changing such a database.

For future schema changes, edit `prisma/schema.prisma`, create and apply a
local development migration with `npm run db:migrate`, regenerate the client
when needed, and commit the schema and migration together. CI validates code
only; it does not apply migrations to deployed databases.
