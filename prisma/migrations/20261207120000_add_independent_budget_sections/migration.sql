BEGIN;

CREATE TABLE "BudgetSection" (
    "id" TEXT NOT NULL,
    "userProfileId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BudgetSection_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "Budget" ADD COLUMN "budgetSectionId" TEXT;

WITH "sectionMap" AS (
    SELECT DISTINCT
        budget."userProfileId",
        budget."month",
        section."id" AS "sourceSectionId",
        section."name",
        'budgetsection_' || md5(
            budget."userProfileId" || chr(31) || budget."month" || chr(31) || section."id"
        ) AS "id"
    FROM "Budget" AS budget
    INNER JOIN "Category" AS category ON category."id" = budget."categoryId"
    INNER JOIN "Section" AS section ON section."id" = category."sectionId"
)
INSERT INTO "BudgetSection" (
    "id",
    "userProfileId",
    "name",
    "month",
    "createdAt",
    "updatedAt"
)
SELECT
    "id",
    "userProfileId",
    "name",
    "month",
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM "sectionMap";

WITH "sectionMap" AS (
    SELECT DISTINCT
        budget."userProfileId",
        budget."month",
        section."id" AS "sourceSectionId",
        'budgetsection_' || md5(
            budget."userProfileId" || chr(31) || budget."month" || chr(31) || section."id"
        ) AS "id"
    FROM "Budget" AS budget
    INNER JOIN "Category" AS category ON category."id" = budget."categoryId"
    INNER JOIN "Section" AS section ON section."id" = category."sectionId"
)
UPDATE "Budget" AS budget
SET "budgetSectionId" = "sectionMap"."id"
FROM "sectionMap"
INNER JOIN "Category" AS category
    ON category."sectionId" = "sectionMap"."sourceSectionId"
WHERE category."id" = budget."categoryId"
    AND budget."userProfileId" = "sectionMap"."userProfileId"
    AND budget."month" = "sectionMap"."month";

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM "Budget" WHERE "budgetSectionId" IS NULL) THEN
        RAISE EXCEPTION 'Cannot require Budget.budgetSectionId: some existing budgets were not backfilled';
    END IF;
END
$$;

ALTER TABLE "Budget" ALTER COLUMN "budgetSectionId" SET NOT NULL;

CREATE INDEX "BudgetSection_userProfileId_month_idx"
    ON "BudgetSection"("userProfileId", "month");
CREATE UNIQUE INDEX "BudgetSection_userProfileId_month_name_key"
    ON "BudgetSection"("userProfileId", "month", "name");
CREATE UNIQUE INDEX "BudgetSection_id_userProfileId_month_key"
    ON "BudgetSection"("id", "userProfileId", "month");
CREATE INDEX "Budget_budgetSectionId_idx" ON "Budget"("budgetSectionId");

ALTER TABLE "BudgetSection"
    ADD CONSTRAINT "BudgetSection_userProfileId_fkey"
    FOREIGN KEY ("userProfileId") REFERENCES "UserProfile"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Budget"
    ADD CONSTRAINT "Budget_budgetSectionId_userProfileId_month_fkey"
    FOREIGN KEY ("budgetSectionId", "userProfileId", "month")
    REFERENCES "BudgetSection"("id", "userProfileId", "month")
    ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
