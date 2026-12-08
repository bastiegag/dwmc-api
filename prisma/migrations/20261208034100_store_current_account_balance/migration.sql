BEGIN;

ALTER TABLE "Account"
    ADD COLUMN "currentBalance" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- Build exact balance movements before dropping the source columns and records.
WITH transaction_effects AS (
    SELECT
        "accountId" AS "accountId",
        SUM(CASE WHEN "type" = 'INCOME' THEN "amount" ELSE -"amount" END) AS "amount"
    FROM "Transaction"
    WHERE "isArchived" = false
      AND "type" IN ('INCOME', 'EXPENSE')
      AND "accountId" IS NOT NULL
    GROUP BY "accountId"

    UNION ALL

    SELECT "fromAccountId" AS "accountId", -SUM("amount") AS "amount"
    FROM "Transaction"
    WHERE "isArchived" = false
      AND "type" = 'TRANSFER'
      AND "fromAccountId" IS NOT NULL
    GROUP BY "fromAccountId"

    UNION ALL

    SELECT "toAccountId" AS "accountId", SUM("amount") AS "amount"
    FROM "Transaction"
    WHERE "isArchived" = false
      AND "type" = 'TRANSFER'
      AND "toAccountId" IS NOT NULL
    GROUP BY "toAccountId"
),
transaction_totals AS (
    SELECT "accountId", SUM("amount") AS "amount"
    FROM (
        SELECT "id" AS "accountId", 0::DECIMAL AS "amount"
        FROM "Account"

        UNION ALL

        SELECT "accountId", "amount"
        FROM transaction_effects
    ) AS movements
    GROUP BY "accountId"
),
adjustment_totals AS (
    SELECT "accountId", SUM("amount") AS "amount"
    FROM "AccountBalanceAdjustment"
    GROUP BY "accountId"
)
UPDATE "Account" AS account
SET "currentBalance" =
    account."startingBalance"
    + transaction_totals."amount"
    + COALESCE(adjustment_totals."amount", 0)
FROM transaction_totals
LEFT JOIN adjustment_totals
    ON adjustment_totals."accountId" = transaction_totals."accountId"
WHERE account."id" = transaction_totals."accountId";

-- The UPDATE above must succeed for every account before any source data is removed.
DROP TRIGGER "AccountBalanceAdjustment_immutable" ON "AccountBalanceAdjustment";
DROP FUNCTION "prevent_account_balance_adjustment_mutation"();
DROP TABLE "AccountBalanceAdjustment";

ALTER TABLE "Account"
    DROP COLUMN "startingBalance",
    DROP COLUMN "type";

DROP TYPE "AccountType";

COMMIT;
