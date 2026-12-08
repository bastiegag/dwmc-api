# Database

## Provider and Ownership

The application uses local PostgreSQL through Prisma. `DATABASE_URL` is the
Prisma connection string for that local database. Supabase Auth is separate:
`UserProfile.authUserId` uniquely links a local profile to a Supabase Auth user.
Every business model is scoped to `UserProfile.id`.

`UserProfile.authUserId` is the unique local reference to the verified
Supabase identity. Email remains owned by Supabase. Profile currency is a
presentation/default preference and does not convert stored amounts or mutate
historical financial values.

## Models

The schema contains `UserProfile`, `Section`, `Category`, `Account`,
`AccountBalanceAdjustment`, `Transaction`, `BudgetSection`, and `Budget`. Relationships,
indexes, constraints, archive
behavior, and Decimal fields are authoritative in `prisma/schema.prisma`.

## Local Setup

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
absent, and applies committed migrations with
`prisma migrate deploy`. It never drops, resets, truncates, or modifies
`dwmc_api`. The runner requires `DWMC_INTEGRATION_TEST=1` for destructive test
operations and rejects missing authorization, production, or remote database configurations. The
PostgreSQL role must have `CREATEDB` permission for automatic initialization;
if it does not, create `dwmc_api_test` with an appropriately privileged local
role before running the suite. CI provides the flag and creates the database
in its isolated PostgreSQL service.

Monetary API values reject null, blank strings, booleans, arrays, non-finite
numbers, values outside `Decimal(12,2)`, and values with more than two decimal
places. Numeric strings and zero where allowed remain supported.

Financial columns use PostgreSQL `Decimal(12,2)`. API monetary inputs must be
finite, within the `Decimal(12,2)` range, and have no more than two decimal
places. Income, expenses, transfers, and budgets follow their type-specific
positive or non-negative rules.

Balances and monthly summaries use integer-cent arithmetic in services.
`currentBalance` includes starting balance, active income and incoming
transfers, minus active expenses and outgoing transfers, plus immutable account
balance adjustments. Budget spending includes only
non-archived expenses in the selected UTC month. Decimal values are converted
to JSON numbers only at the response boundary.

The `20261206091000_remove_adjustment_transactions` migration preserves any
legacy adjustment rows in `_TransactionAdjustmentArchive`. It folds the exact
sum of non-archived adjustments into each associated account's
`startingBalance`, including archived accounts, then removes the rows from the
active transaction model and replaces the enum with `INCOME`, `EXPENSE`, and
`TRANSFER`. Archived adjustments never affected calculated balances and are
archived for audit only. The migration aborts if an active adjustment has no
associated account, because its financial effect cannot be preserved safely.
The migration is applied atomically by Prisma; take a database backup before
deployment and validate the archived row count and account balances afterward.
Restoring legacy rows requires a reviewed rollback because the active enum and
starting-balance fold must be reversed together.

`AccountBalanceAdjustment` stores an immutable signed correction, the balance
before and after reconciliation, an optional note, and its creation time. Its
account/time index supports aggregation and newest-first history. The
`20261206110000_add_account_balance_adjustments` migration is additive to the
current account/transaction data; it does not modify `startingBalance` or
transaction records. A database trigger rejects updates and deletes to
adjustment rows.

See [Account Balance Calculation](account-balances.md) for the calculation,
reconciliation behavior, and the balance-preservation review of the older
ADJUSTMENT-removal migration.

`BudgetSection` is an independent user-owned group for a single budget month; it
does not reference the category `Section` model. A composite foreign key from
`Budget` to `(BudgetSection.id, userProfileId, month)` enforces matching
ownership and month in the database, and restricts deleting sections with
budgets. The existing unique constraint on
`Budget(userProfileId, categoryId, month)` remains unchanged.

The additive `20261207120000_add_independent_budget_sections` migration creates
initial budget sections for each existing user, month, and original category
section, then assigns all matching budgets—including archived budgets—before
making `Budget.budgetSectionId` required. It does not update budget IDs,
categories, months, amounts, timestamps, transactions, or category sections.
New budget sections remain independent when the original category section is
later renamed or archived.

Before deployment, record the results of these checks:

```sql
SELECT "isArchived", COUNT(*), COALESCE(SUM("amount"), 0)
FROM "Transaction"
WHERE "type" = 'ADJUSTMENT'
GROUP BY "isArchived";

SELECT "accountId", COUNT(*), SUM("amount")
FROM "Transaction"
WHERE "type" = 'ADJUSTMENT' AND "isArchived" = false
GROUP BY "accountId";
```

The first query provides the archive count and Decimal total; the second
identifies every account whose starting balance will be folded. Preserve both
outputs with the deployment record and compare post-migration balances before
releasing clients that no longer send the removed transaction type.

## Migration Workflow

Migration history is committed under `prisma/migrations`.

```bash
npm run db:generate
npm run db:migrate       # create/apply a local development migration
npm run db:studio
npm run db:reset         # destructive local reset
npm run db:seed
```

Edit the schema, run `npm run db:migrate`, regenerate the client when needed,
and commit the schema and migration together. CI validates code but does not
connect to a database or apply migrations remotely.
