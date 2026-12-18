# Account Balance Management

`Account.currentBalance` is the persisted balance. Users may set it directly to
a positive, negative, or zero amount. Creating or updating an account balance
does not create a transaction or change income, expense, budget, category, or
transaction reporting.

## Transaction effects

Persisted transactions maintain account balances:

- Income increments its account.
- Expenses decrement their account.
- Transfers decrement the source and increment the destination.

Creating or updating a transaction and changing its account balances happen in
one Prisma transaction. When a transaction changes, the service reverses its
previous financial effect and applies the new one. Deleting a transaction
permanently removes it and reverses the effect in the same transaction.
Metadata-only updates do not move money.

Transaction writes lock affected account rows in sorted ID order. Account
balance increments and decrements are atomic database operations, so concurrent
transaction mutations and a user's direct balance overwrite serialize on the
same account rows. A failed balance update rolls back the transaction change.

## Reporting boundaries

Manually replacing `currentBalance` affects account balances and summaries
that report the stored balance. It does not create transaction history and
does not affect income, expense, budget consumption, transaction counts, or
category spending reports. Permanently deleted transactions are absent from
balance calculations and transaction-based reports.

## Database initialization

The current Prisma history contains two migrations:
`20260702000000_initial` and `20261211120000_add_protected_default_account`.
The initial migration creates the stored account balance model and protected
default classification keys. The additive migration adds and backfills the
protected default account for existing profiles. Default `Other`,
`Uncategorized`, and `Main account` rows are provisioned transactionally when
a user profile is first created or loaded.

This consolidated initial migration is for new local databases. Do not apply it
to a database that has already recorded the former migration history, and do
not reset or otherwise modify a deployed database. Existing installations
require an explicitly planned migration and baselining strategy before this
schema can be introduced.
