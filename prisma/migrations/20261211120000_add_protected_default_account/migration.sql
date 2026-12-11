CREATE TYPE "SystemAccountKey" AS ENUM ('DEFAULT');

ALTER TABLE "Account"
ADD COLUMN "systemKey" "SystemAccountKey";

CREATE UNIQUE INDEX "Account_userProfileId_systemKey_key"
ON "Account"("userProfileId", "systemKey");

DO $$
DECLARE
    profile_record RECORD;
    candidate_name TEXT;
    candidate_id TEXT;
    name_suffix INTEGER;
    id_suffix INTEGER;
BEGIN
    FOR profile_record IN
        SELECT "id"
        FROM "UserProfile"
        ORDER BY "id"
    LOOP
        IF EXISTS (
            SELECT 1
            FROM "Account"
            WHERE "userProfileId" = profile_record."id"
              AND "systemKey" = 'DEFAULT'
        ) THEN
            CONTINUE;
        END IF;

        candidate_name := 'Main account';
        name_suffix := 2;
        WHILE EXISTS (
            SELECT 1
            FROM "Account"
            WHERE "userProfileId" = profile_record."id"
              AND "name" = candidate_name
        ) LOOP
            candidate_name :=
                left('Main account', 80 - char_length(' (' || name_suffix || ')'))
                || ' (' || name_suffix || ')';
            name_suffix := name_suffix + 1;
        END LOOP;

        candidate_id := 'default-account-' || profile_record."id";
        id_suffix := 2;
        WHILE EXISTS (
            SELECT 1
            FROM "Account"
            WHERE "id" = candidate_id
        ) LOOP
            candidate_id :=
                'default-account-' || profile_record."id" || '-' || id_suffix;
            id_suffix := id_suffix + 1;
        END LOOP;

        INSERT INTO "Account" (
            "id",
            "userProfileId",
            "name",
            "currentBalance",
            "goal",
            "color",
            "icon",
            "systemKey",
            "createdAt",
            "updatedAt"
        )
        VALUES (
            candidate_id,
            profile_record."id",
            candidate_name,
            0,
            NULL,
            'primary',
            'wallet',
            'DEFAULT',
            CURRENT_TIMESTAMP,
            CURRENT_TIMESTAMP
        );
    END LOOP;
END
$$;
