CREATE TABLE "AccountBalanceAdjustment" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "previousBalance" DECIMAL(12,2) NOT NULL,
    "resultingBalance" DECIMAL(12,2) NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccountBalanceAdjustment_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AccountBalanceAdjustment_accountId_createdAt_idx"
    ON "AccountBalanceAdjustment"("accountId", "createdAt" DESC);

ALTER TABLE "AccountBalanceAdjustment"
    ADD CONSTRAINT "AccountBalanceAdjustment_accountId_fkey"
    FOREIGN KEY ("accountId") REFERENCES "Account"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION "prevent_account_balance_adjustment_mutation"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'Account balance adjustment records are immutable'
        USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "AccountBalanceAdjustment_immutable"
    BEFORE UPDATE OR DELETE ON "AccountBalanceAdjustment"
    FOR EACH ROW
    EXECUTE FUNCTION "prevent_account_balance_adjustment_mutation"();
