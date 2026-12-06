-- Preserve legacy adjustment records outside the active transaction model so
-- the migration is auditable and can be reversed with a reviewed rollback.
CREATE TABLE "_TransactionAdjustmentArchive" (
    "id" TEXT NOT NULL,
    "userProfileId" TEXT NOT NULL,
    "accountId" TEXT,
    "amount" DECIMAL(12,2) NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "note" TEXT,
    "isArchived" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "archivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "_TransactionAdjustmentArchive_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "_TransactionAdjustmentArchive_userProfileId_idx"
    ON "_TransactionAdjustmentArchive"("userProfileId");

CREATE INDEX "_TransactionAdjustmentArchive_accountId_idx"
    ON "_TransactionAdjustmentArchive"("accountId");

INSERT INTO "_TransactionAdjustmentArchive" (
    "id",
    "userProfileId",
    "accountId",
    "amount",
    "date",
    "note",
    "isArchived",
    "createdAt",
    "updatedAt"
)
SELECT
    "id",
    "userProfileId",
    "accountId",
    "amount",
    "date",
    "note",
    "isArchived",
    "createdAt",
    "updatedAt"
FROM "Transaction"
WHERE "type" = 'ADJUSTMENT';

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM "Transaction"
        WHERE "type" = 'ADJUSTMENT'
          AND "isArchived" = false
          AND "accountId" IS NULL
    ) THEN
        RAISE EXCEPTION
            'Cannot migrate active adjustment transactions without an accountId';
    END IF;
END
$$;

-- Active adjustments contributed to balances. Fold their exact Decimal(12,2)
-- totals into the associated account baseline before removing the rows.
UPDATE "Account" AS account
SET "startingBalance" = account."startingBalance" + totals."amount"
FROM (
    SELECT "accountId", SUM("amount") AS "amount"
    FROM "Transaction"
    WHERE "type" = 'ADJUSTMENT'
      AND "isArchived" = false
      AND "accountId" IS NOT NULL
    GROUP BY "accountId"
) AS totals
WHERE account."id" = totals."accountId";

DELETE FROM "Transaction"
WHERE "type" = 'ADJUSTMENT';

ALTER TYPE "TransactionType" RENAME TO "TransactionType_old";

CREATE TYPE "TransactionType" AS ENUM ('INCOME', 'EXPENSE', 'TRANSFER');

ALTER TABLE "Transaction"
    ALTER COLUMN "type" TYPE "TransactionType"
    USING "type"::text::"TransactionType";

DROP TYPE "TransactionType_old";
