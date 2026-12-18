# API Design

## Base and Authentication

The API is served from the backend origin. Resource routes use `/api/v1`. `GET /health` and `GET /ready` are public. All other current routes require a Supabase access token in `Authorization: Bearer <token>`.

This file is the maintained HTTP contract; the repository does not expose a
generated OpenAPI or Swagger endpoint. Domain concepts are summarized in
[Domain Model](domain.md), and implementation boundaries are in
[Architecture](architecture.md).

## Response Envelopes

Ordinary success:

```json
{ "data": {} }
```

Cursor pagination:

```json
{ "data": [], "nextCursor": null }
```

Offset pagination:

```json
{ "data": [], "meta": { "page": 1, "pageSize": 25, "total": 0, "totalPages": 0 } }
```

Errors:

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Validation failed", "issues": {} } }
```

`issues` is optional. Current error codes map to `401` unauthorized, `403` forbidden, `404` not found, `422` validation error, `409` conflict, and `500` internal error. Some explicit domain validation checks use `400`; the route/service source and tests are authoritative for individual cases.

Requests are limited to 1 MiB at the application boundary and receive standard
security response headers. The API emits an `X-Request-ID` response header and
includes the same request ID in structured request logs. Oversized request
bodies return `413`.

## Endpoint Inventory

| Method           | Path                            | Access        | Result                                             |
| ---------------- | ------------------------------- | ------------- | -------------------------------------------------- |
| GET              | `/health`                       | Public        | `{ data: { status: "ok" } }`.                      |
| GET              | `/ready`                        | Public        | Database readiness or `503`.                       |
| GET              | `/api/v1/auth/me`               | Authenticated | Supabase user and synchronized `UserProfile`.      |
| GET/POST         | `/api/v1/sections`              | Authenticated | Cursor-paginated list or create.                   |
| GET/PATCH/DELETE | `/api/v1/sections/:id`          | Authenticated | Read, update, or permanently delete a section.     |
| GET/POST         | `/api/v1/categories`            | Authenticated | Cursor-paginated list or create.                   |
| GET/PATCH/DELETE | `/api/v1/categories/:id`        | Authenticated | Read, update, or permanently delete a category.    |
| GET/POST         | `/api/v1/accounts`              | Authenticated | Account list or create.                            |
| GET/PATCH/DELETE | `/api/v1/accounts/:id`          | Authenticated | Read, update, or permanently delete an account.    |
| GET/POST         | `/api/v1/transactions`          | Authenticated | Offset-paginated list or create.                   |
| GET              | `/api/v1/transactions/overview` | Authenticated | Filtered monthly transaction aggregates.           |
| GET/PATCH/DELETE | `/api/v1/transactions/:id`      | Authenticated | Read, update, or permanently delete a transaction. |
| GET              | `/api/v1/summary/monthly`       | Authenticated | Monthly summary and recent transactions.           |
| GET/POST         | `/api/v1/budget-sections`       | Authenticated | Month-scoped budget section list or create.        |
| PATCH/DELETE     | `/api/v1/budget-sections/:id`   | Authenticated | Rename or delete an empty budget section.          |
| GET/POST         | `/api/v1/budgets`               | Authenticated | Monthly budget list or create.                     |
| GET/PATCH/DELETE | `/api/v1/budgets/:id`           | Authenticated | Read, update, or permanently delete a budget.      |
| GET/PATCH        | `/api/v1/profile`               | Authenticated | Current user's profile; GET initializes it.        |

Request schemas are defined beside each route in `src/modules/*/*.schema.ts`.
Business rules and resource filters are summarized in this document; the route,
schema, service, and integration tests remain authoritative for implementation
details.

## Query and Pagination

Sections and categories use `cursor` and `limit` query parameters. The shared pagination schema defaults `limit` to `50` and bounds it from `1` to `100`.

Budget sections require `month=YYYY-MM` and use the same `cursor` and `limit`
pagination contract.

Transactions use `page` and `pageSize`, plus optional type, account/category relation IDs, date/month, and search filters. Search is trimmed, case-insensitive, and supports partial-string matching against both `merchant` and `note`. A `month=YYYY-MM` filter is converted to the UTC month range. `startDate` and `endDate` are also supported by the transaction schema.

### Monthly transaction overview

`GET /api/v1/transactions/overview?month=YYYY-MM` returns an authenticated
monthly aggregate in the ordinary `{ "data": ... }` envelope. Its strict query
accepts only:

| Parameter    | Required | Meaning                                                                                                                            |
| ------------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `month`      | Yes      | Calendar month in `YYYY-MM`.                                                                                                       |
| `type`       | No       | `INCOME`, `EXPENSE`, or `TRANSFER`.                                                                                                |
| `accountId`  | No       | Match `Transaction.accountId`, as in Transaction History. It does not match transfer source or destination accounts.               |
| `categoryId` | No       | Match the transaction category.                                                                                                    |
| `search`     | No       | Trimmed search string (maximum 120 characters), matched case-insensitively against merchant or note using partial-string matching. |

Pagination and all other query parameters are rejected. The same combined
filters, case-insensitive merchant/note search semantics, and UTC month boundaries are used as Transaction History; ownership
of supplied account and category IDs is validated. The aggregate covers all
matching transactions, regardless of Transaction History pagination.

The response contains `month`, `totals`, `counts`, `dailyCashFlow`, and
`expenseBreakdown`. Totals and daily amounts are JSON numbers in currency
units. `netTotal` is income minus expenses; transfers are counted once in
`transferTotal` but never affect net cash flow. Counts include every matching
transaction by type. `dailyCashFlow` is chronologically ordered and includes
one zero-filled row for every UTC calendar day, including leap days.

Expense breakdown rows are grouped by category ID and include current category
name/icon and current section `id`, `name`, and `color`. Amounts and counts
reflect only matching expenses; percentages use the filtered expense total.
When legacy or deleted category metadata is unavailable, the expense remains
in a fallback row with nullable category/section metadata rather than being
omitted. With no matching expenses, the breakdown is empty. With no matching
transactions, all totals and counts are zero and the full daily series is
returned.

Abbreviated example (the actual daily array contains every day of the month):

```json
{
    "data": {
        "month": "2026-12",
        "totals": {
            "incomeTotal": 4250,
            "expenseTotal": 3180,
            "transferTotal": 500,
            "netTotal": 1070,
            "transactionCount": 42
        },
        "counts": { "income": 2, "expense": 36, "transfer": 4 },
        "dailyCashFlow": [
            {
                "date": "2026-12-01",
                "incomeTotal": 2125,
                "expenseTotal": 120,
                "transferTotal": 0,
                "netTotal": 2005
            }
        ],
        "expenseBreakdown": [
            {
                "categoryId": "category-id",
                "name": "Groceries",
                "icon": "shopping-cart",
                "section": {
                    "id": "section-id",
                    "name": "Living",
                    "color": "success"
                },
                "total": 680,
                "transactionCount": 12,
                "percentage": 21.3836478
            }
        ]
    }
}
```

Missing/invalid months, unsupported filters, invalid filter values, or
pagination parameters return the standard `422` validation error. Missing
authentication returns `401`; an account or category filter not owned by the
authenticated user returns `404`. The endpoint reports persisted transaction
activity only: manual account balance changes, account goals, and the Dashboard
monthly summary do not affect it.

Budgets accept `month` and `categoryId`. Summary accepts `month` and `recentLimit`; recent results are capped at `20` and default to `5`.

## Dates, Money, and Deletion

Dates serialize as ISO strings. Month values use `YYYY-MM` and are calculated with UTC start-of-month and next-month boundaries. Prisma Decimal values are serialized to JSON numbers. DELETE operations permanently remove records; there are no archive fields or include-archived filters.

For frontend consumption patterns, see the
[frontend API documentation](https://github.com/bastiegag/dwmc-client/blob/main/docs/api.md).
Authentication and authorization responsibilities are documented in
[Security Model](security.md). When changing a contract, inspect the frontend
client before merging the backend change.

## Financial and authorization boundaries

The API is authoritative for monetary validation and calculations. Monetary
inputs are finite, limited to PostgreSQL `Decimal(12,2)`, and restricted to
two decimal places before persistence. Account balances and summaries use
integer-cent arithmetic. Persisted transactions contribute to balances,
summaries, and budget expense totals until permanently deleted.

See [Domain Model](domain.md) for the conceptual relationships and
[Database](database.md) for which integrity rules are enforced by PostgreSQL
versus application services.

Authenticated resource queries are scoped by the local `UserProfile.id`
resolved from the verified Supabase user. Services validate ownership of every
referenced account, category, category section, and budget section before
creating or updating a resource; clients cannot introduce cross-user references
through payloads.

## Domain rules

Accounts have no type field. Account names are unique per user. Every
successfully initialized profile has one protected default account, initially
named `Main account` with a zero balance, no goal, `primary` color, and `wallet`
icon. Account responses expose `isSystem`; the internal `systemKey` is never
part of the API contract. The default account's name, balance, goal, color, and
icon are editable, while its ID, ownership, and system identity are immutable.
It cannot be deleted at any balance. If an ordinary account already uses the
initial name when a default is provisioned, the default receives the first
available deterministic suffix such as `Main account (2)`.

`POST /api/v1/accounts` accepts `name`, optional `currentBalance`, optional
positive `goal`, `color`, and `icon`; an omitted balance defaults to zero.
`PATCH /api/v1/accounts/:id` accepts those fields optionally and replaces
`currentBalance` only when supplied. Clients cannot submit `systemKey` or
`isSystem`. Balances may be positive, negative, or zero. Goals are not
restricted by account type. Ordinary accounts can be permanently deleted only
when their current balance is zero. Deleting an ordinary account preserves
transaction history by setting its account references to null.

Clients should identify the default account by `isSystem`, not its display
name. Account preselection for new income and expense transactions is a
client responsibility; the transaction API does not assign an account
automatically.

Manual balance updates change only `Account.currentBalance`; they do not
create transactions or affect income, expense, budget, or transaction reports.
See [Account Balance Management](account-balances.md) for transaction balance
updates and migration details.

Transactions use one of `INCOME`, `EXPENSE`, or `TRANSFER`. Income and expense
use one account and always persist a category. `categoryId` remains optional and
nullable in create requests: an omitted or explicit `null` value resolves to
the authenticated user's protected `Uncategorized` category. A supplied
category must belong to the authenticated user and is preserved; invalid or
unauthorized IDs are rejected rather than defaulted. Transfers use different
`fromAccountId` and `toAccountId` values and do not use a category. All
transaction amounts must be positive. Updating a transaction reverses its
previous balance effect and applies the new one atomically. Deleting a
transaction permanently removes it and reverses its balance effect once.

When updating an income or expense, omitting `categoryId` preserves the
existing category, while explicitly sending `null` assigns `Uncategorized`.
Legacy income or expense rows with a null category are assigned
`Uncategorized` when updated. Changing to `TRANSFER` clears the category;
changing from `TRANSFER` to `INCOME` or `EXPENSE` defaults to `Uncategorized`
unless a valid category is supplied.

Sections and categories form a user-owned two-level hierarchy. A category's
section must belong to the same user. Each user has protected default `Other`
and `Uncategorized` records. Their display properties may be edited, but their
system identities and ownership remain immutable. The default category must
remain in the default section. Clients should use `isSystem` rather than
display names to identify these records. Deleting a section moves its
categories into `Other`, resolving name collisions with a deterministic suffix.
Deleting a category reassigns its transactions to `Uncategorized` and deletes
budgets associated with that category in the same transaction. The protected
defaults cannot be deleted.

Budget sections are independent, user-defined groups scoped to one
`YYYY-MM` month. `POST /api/v1/budget-sections` accepts `{ "name", "month" }`;
`PATCH /api/v1/budget-sections/:id` accepts `{ "name" }`. Names are unique per
user and month. `DELETE /api/v1/budget-sections/:id` permanently deletes only
empty sections and returns `409` when any budget references the section. The list returns `{ data, nextCursor }`; create returns
`201` with `{ data: { id, userProfileId, name, month, createdAt, updatedAt } }`.
Rename and delete return the section in the standard `{ data }` envelope.
An unowned section is reported as `404`; duplicate names and attempts to delete
a non-empty section return `409`.

Budgets are monthly category targets assigned to a budget section.
`POST /api/v1/budgets` requires `categoryId`, `budgetSectionId`, `month`, and
`amount`; the category and budget section must belong to the current user, and
the budget section month must match the budget month. The category may come
from any original category section. A category can still be budgeted only once
per user and month. `PATCH /api/v1/budgets/:id` can move a budget by changing
`budgetSectionId`, but cannot change its month; including `month` in a patch is
a validation error (`422`). Responses include
`budgetSectionId` and `{ id, name, month }` budget section metadata alongside
the original category and its category-section metadata. Spending counts persisted
expense transactions for the same user and category in the UTC month range,
regardless of budget section.

The monthly summary uses an inclusive UTC month start and exclusive next-month
boundary. Its account breakdown represents activity during that month, not
current or historical end-of-month balances.

Profile updates accept only `firstName`, `lastName`, `displayName`, and
`preferredCurrency`; editable empty text is represented as `null`, and
supported currencies are CAD, USD, and EUR. Email and identity fields remain
read-only because they belong to Supabase Auth.

Summary responses include the selected period, totals, top income and expense
categories, account activity, and recent transactions. `Uncategorized` is
included in category breakdowns like any other category, while transfers remain
excluded from category aggregations.
