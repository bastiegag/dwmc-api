BEGIN;

DO $$
DECLARE
    role_name TEXT;
    role_state RECORD;
    database_name TEXT := current_database();
    database_owner_oid OID;
    schema_owner_oid OID;
BEGIN
    IF NOT COALESCE(
        (SELECT rolcreaterole FROM pg_roles WHERE rolname = current_user),
        FALSE
    ) THEN
        RAISE EXCEPTION
            'Current role % needs CREATEROLE to provision DWMC roles',
            current_user;
    END IF;

    FOREACH role_name IN ARRAY ARRAY['dwmc_migrator', 'dwmc_runtime'] LOOP
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
            EXECUTE format(
                'CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS',
                role_name
            );
        END IF;

        SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolinherit,
               rolreplication, rolbypassrls
        INTO role_state
        FROM pg_roles
        WHERE rolname = role_name;

        IF NOT role_state.rolcanlogin
           OR role_state.rolsuper
           OR role_state.rolcreatedb
           OR role_state.rolcreaterole
           OR role_state.rolinherit
           OR role_state.rolreplication
           OR role_state.rolbypassrls THEN
            RAISE EXCEPTION
                'Role % has unsafe or incompatible attributes; inspect it manually. This script never alters roles.',
                role_name;
        END IF;

        IF EXISTS (
            SELECT 1
            FROM pg_auth_members AS membership
            JOIN pg_roles AS member ON member.oid = membership.member
            WHERE member.rolname = role_name
        ) THEN
            RAISE EXCEPTION
                'Role % has role memberships; inspect them manually. This script never changes memberships.',
                role_name;
        END IF;
    END LOOP;

    SELECT datdba
    INTO database_owner_oid
    FROM pg_database
    WHERE datname = database_name;

    IF database_owner_oid <> (SELECT oid FROM pg_roles WHERE rolname = current_user) THEN
        RAISE EXCEPTION
            'Current role % must own the target database to provision database privileges',
            current_user;
    END IF;

    EXECUTE format(
        'REVOKE ALL PRIVILEGES ON DATABASE %I FROM dwmc_migrator, dwmc_runtime',
        database_name
    );
    EXECUTE format(
        'GRANT CONNECT ON DATABASE %I TO dwmc_migrator, dwmc_runtime',
        database_name
    );

    IF to_regnamespace('dwmc') IS NULL THEN
        EXECUTE format('GRANT CREATE ON DATABASE %I TO dwmc_migrator', database_name);
    ELSE
        SELECT nspowner
        INTO schema_owner_oid
        FROM pg_namespace
        WHERE nspname = 'dwmc';

        IF schema_owner_oid <> (SELECT oid FROM pg_roles WHERE rolname = 'dwmc_migrator') THEN
            RAISE EXCEPTION
                'Schema dwmc is not owned by dwmc_migrator; stop and inspect before continuing';
        END IF;

        EXECUTE format('REVOKE CREATE ON DATABASE %I FROM dwmc_migrator', database_name);
    END IF;
END
$$;

COMMIT;
