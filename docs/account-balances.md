# Account Balance Calculation

`currentBalance` is derived from persisted account data; it is never stored on
`Account`. The balance uses exact integer-cent arithmetic:

```text
startingBalance
+ active income
- active expenses
+ incoming transfers
- outgoing transfers
+ account balance adjustments
```

Archived transactions do not affect balances. Reconciliation records a signed
correction, the prior balance, and the resulting balance without changing
`startingBalance` or creating a transaction. The database prevents adjustment
records from being updated or deleted.

The account balance service batches transaction movements and adjustment sums
for lists of accounts. Account totals and other consumers that use
`currentBalance` therefore include reconciliations, while transaction-based
income, expense, budget, category, and dashboard activity reports remain
unchanged.

## Reconciliation consistency

The reconciliation endpoint locks the account row, reads the latest account
baseline and aggregated activity, then inserts the correction in the same
database transaction. Transaction creation, update, and archival acquire the
same account row locks (transfers lock both accounts in sorted order).
Account starting-balance updates and archival also update that row. This
serializes any operation that can change the reconciled balance and prevents a
concurrent movement from being omitted from the correction.

Repeating a request with the same actual balance is safe: once the first
reconciliation is committed, the repeated request observes the corrected
balance and returns a successful no-op without another record.

## Legacy adjustment migration

The earlier `20261206091000_remove_adjustment_transactions` migration copied
legacy adjustment rows to `_TransactionAdjustmentArchive`, added the exact
sum of active adjustments to each affected account's `startingBalance`, and
only then removed the transaction rows and enum value. Archived adjustments
were not included because they did not affect balances. Thus existing
calculated account balances were preserved by the enum-removal migration.
The new adjustment table is additive and does not change account baselines.
