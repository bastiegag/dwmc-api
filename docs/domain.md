# Domain Model

This document describes the backend's domain concepts and invariants. Request
and response fields are defined in [API Design](api.md); database constraints
and persistence behavior are defined in [Database](database.md).

## Ownership and relationships

Supabase Auth identifies a person. The backend maps that identity to one local
`UserProfile`, which owns their accounts, sections, categories, transactions,
budget sections, and budgets.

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
    Account ||--o{ Transaction : account
    Account ||--o{ Transaction : transfer_source
    Account ||--o{ Transaction : transfer_destination
    Category ||--o{ Budget : targeted_by
    BudgetSection ||--o{ Budget : organizes
```

The API derives ownership from the verified Supabase identity, never from a
client-supplied profile ID. Services validate ownership of related resources
before writes. Database-level constraints enforce profile references and the
budget-section owner/month relationship; see [Database](database.md) for the
boundary between database and service guarantees.

## Accounts and transactions

An account is a user-owned location with a stored `currentBalance`, optional
positive `goal`, color, and icon. There is no account-type field. A protected
default account is provisioned for every initialized profile. Users may
manually set any account balance to a positive, negative, or zero amount.

Transactions represent positive-amount income, expenses, or transfers. Income
adds to one account; expenses subtract from one account; transfers subtract
from a source and add to a different destination. Creating, editing, or
permanently deleting a transaction applies or reverses these effects
atomically. A direct balance edit does not create transaction history or alter
transaction-based reports. Transfers are excluded from net income/expense and
category spending totals.

Income and expense transactions use a category. If none is provided, the
user's protected `Uncategorized` category is used. Transfers have no category.
The detailed rules for changing transaction type or category are in
[API Design](api.md); stored-balance behavior is described in
[Account Balance Management](account-balances.md).

## Sections and categories

Sections group a user's categories. Every category belongs to one section owned
by the same profile. A protected `Other` section and `Uncategorized` category
are provisioned for each profile; their system identity and ownership cannot
be changed or deleted, though their display properties can be edited.

Deleting an ordinary section moves its categories into `Other`. Deleting an
ordinary category reassigns its transactions to `Uncategorized` and removes
its budgets in the same database transaction. These are permanent operations;
the application has no archive state.

## Budgets and summaries

A budget is a monthly target for one category and is organized under a
user-owned budget section for the same month. Budget sections are independent
of category sections. Category spending is calculated from persisted expense
transactions for that category and UTC month; it does not depend on the budget
section.

The monthly summary and transaction overview are derived from persisted
transactions and UTC month boundaries. Transfers do not change net cash flow.
Summary account activity describes activity in the requested period, not
historical end-of-month account balances. Manually entered balances and account
goals do not affect transaction aggregates.

## Profile and money

The profile links Supabase identity to local domain data and stores editable
name fields, a preferred currency, and locale. Currency is a display/default
preference; the backend does not convert amounts or change historical records
when it changes.

Persisted monetary fields use PostgreSQL `Decimal(12,2)`. API amounts are
validated for range and cent precision, and calculations use integer cents
where aggregate arithmetic is required. Values are serialized as JSON numbers
at the API boundary.
