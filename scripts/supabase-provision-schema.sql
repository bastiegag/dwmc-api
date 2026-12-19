BEGIN;

DO $$
DECLARE
    schema_owner_oid OID;
BEGIN
    IF current_user <> 'dwmc_migrator' THEN
        RAISE EXCEPTION
            'Run this script as dwmc_migrator, not as %',
            current_user;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dwmc_runtime') THEN
        RAISE EXCEPTION 'Role dwmc_runtime must be provisioned first';
    END IF;

    IF to_regnamespace('dwmc') IS NULL THEN
        IF NOT has_database_privilege(current_user, current_database(), 'CREATE') THEN
            RAISE EXCEPTION
                'Temporary database CREATE privilege is required to create schema dwmc';
        END IF;

        EXECUTE 'CREATE SCHEMA dwmc';
    END IF;

    SELECT nspowner
    INTO schema_owner_oid
    FROM pg_namespace
    WHERE nspname = 'dwmc';

    IF schema_owner_oid <> (SELECT oid FROM pg_roles WHERE rolname = current_user) THEN
        RAISE EXCEPTION
            'Schema dwmc is not owned by dwmc_migrator; stop and inspect before continuing';
    END IF;
END
$$;

REVOKE ALL PRIVILEGES ON SCHEMA dwmc FROM PUBLIC, dwmc_runtime;
GRANT USAGE ON SCHEMA dwmc TO dwmc_runtime;

REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA dwmc FROM PUBLIC, dwmc_runtime;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA dwmc FROM PUBLIC, dwmc_runtime;

ALTER DEFAULT PRIVILEGES
    REVOKE ALL ON TABLES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES
    REVOKE ALL ON SEQUENCES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES
    REVOKE ALL ON TYPES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA dwmc
    REVOKE ALL ON TABLES FROM dwmc_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA dwmc
    REVOKE ALL ON SEQUENCES FROM dwmc_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA dwmc
    REVOKE ALL ON TYPES FROM dwmc_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA dwmc
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO dwmc_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA dwmc
    GRANT USAGE, SELECT ON SEQUENCES TO dwmc_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA dwmc
    GRANT USAGE ON TYPES TO dwmc_runtime;

DO $$
DECLARE
    object_name TEXT;
BEGIN
    FOR object_name IN
        SELECT tablename
        FROM pg_tables
        WHERE schemaname = 'dwmc'
          AND tablename <> '_prisma_migrations'
    LOOP
        EXECUTE format(
            'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE dwmc.%I TO dwmc_runtime',
            object_name
        );
    END LOOP;

    FOR object_name IN
        SELECT sequence_name
        FROM information_schema.sequences
        WHERE sequence_schema = 'dwmc'
    LOOP
        EXECUTE format(
            'GRANT USAGE, SELECT ON SEQUENCE dwmc.%I TO dwmc_runtime',
            object_name
        );
    END LOOP;

    FOR object_name IN
        SELECT type.typname
        FROM pg_type AS type
        JOIN pg_namespace AS namespace ON namespace.oid = type.typnamespace
        WHERE namespace.nspname = 'dwmc'
          AND type.typtype = 'e'
    LOOP
        EXECUTE format(
            'REVOKE ALL PRIVILEGES ON TYPE dwmc.%I FROM PUBLIC, dwmc_runtime',
            object_name
        );
        EXECUTE format('GRANT USAGE ON TYPE dwmc.%I TO dwmc_runtime', object_name);
    END LOOP;

    IF to_regclass('dwmc._prisma_migrations') IS NOT NULL THEN
        EXECUTE
            'REVOKE ALL PRIVILEGES ON TABLE dwmc._prisma_migrations FROM dwmc_runtime, PUBLIC';
    END IF;
END
$$;

COMMIT;
