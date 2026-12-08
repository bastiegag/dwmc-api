# Account Balance Management

`Account.currentBalance` is the persisted account balance. Users may replace
it directly with a positive, negative, or zero amount. Creating or updating an
account balance does not create a transaction and does not change income,
expense, budget, category, or transaction reporting.

## Transaction effects

Active transaction movements maintain the stored balance:

- Income increments its account.
- Expenses decrement their account.
- Transfers decrement the source and increment the destination.

Creating a transaction and updating its account balances happen in one Prisma
transaction. When a transaction changes, the service reverses its previous
effect if it was active, then applies the new effect if it remains active.
Archiving reverses an active effect; restoring reapplies it. Repeated archive
requests and metadata-only updates do not apply a movement twice.

Transaction writes lock affected account rows in sorted ID order. Account
balance increments and decrements are atomic database operations, so concurrent
transaction mutations and a user's direct balance overwrite serialize on the
same account rows. A failed balance update rolls back the transaction change.

## Migration preservation

The `20261208034100_store_current_account_balance` migration initializes every
account from the previous calculation:

```text
startingBalance
+ active income
- active expenses
+ incoming transfers
- outgoing transfers
+ account balance adjustments
```

Archived accounts are included. Archived transactions are excluded because
they did not contribute to the previous balance. The previous
`20261206091000_remove_adjustment_transactions` migration had already folded
active legacy adjustment transactions into `startingBalance`;
archived legacy adjustments had no balance effect. Its temporary archive was
removed in the following `20261206174233_balance` migration. This migration
preserves account IDs, goals, transactions, transfers, and budgets before
removing the obsolete baseline, type, and adjustment structures.

`src/integration-tests/account-balance-migration.integration.test.ts` runs the
backfill against an isolated schema in the dedicated integration database and
checks active and archived account balances and transaction preservation.
