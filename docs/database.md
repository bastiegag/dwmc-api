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
`Transaction`, `BudgetSection`, and `Budget`. Relationships,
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

`Account.currentBalance` is stored as `Decimal(12,2)` and can be overwritten
directly by the user. Transaction creation, edits, transfers, archiving, and
restoration update the affected account balances with atomic Decimal
increments/decrements in the same Prisma transaction. Archived transactions
have no balance effect. Manual balance updates do not alter transaction
records, monthly summaries, or budget spending. Budget spending includes only
non-archived expenses in the selected UTC month. Decimal values are converted
to JSON numbers only at the response boundary.

The `20261206091000_remove_adjustment_transactions` migration folded active
legacy adjustment transactions into `Account.startingBalance` and removed
them from the active transaction model. Archived legacy adjustments did not
affect balances. The temporary `_TransactionAdjustmentArchive` was dropped by
the subsequent `20261206174233_balance` migration. The intervening
`20261206110000_add_account_balance_adjustments` migration introduced
independent signed account corrections.

The `20261208034100_store_current_account_balance` migration adds
`Account.currentBalance` and backfills each account, including archived
accounts, from its starting balance, active income/expense/transfer effects,
and all existing account balance adjustments. It drops the old balance/type
columns and adjustment records only after the backfill succeeds. The update
uses PostgreSQL Decimal arithmetic inside an explicit transaction; a value
that cannot fit `Decimal(12,2)` aborts the migration before source data is
removed. Account IDs, goals, active and archived income/expense/transfer
records, and budgets remain unchanged. Do not reset the database; take a
backup and run the dedicated migration-preservation integration test before
deployment.

See [Account Balance Management](account-balances.md) for transaction
synchronization and the preserved calculation rules.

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
