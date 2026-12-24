import { createHash } from 'node:crypto'

export const MIGRATION_SCHEMA = 'dwmc'
export const MIGRATION_ROLE = 'dwmc_migrator'

export type MigrationEnvironment = 'staging' | 'production'

export type MigrationConfigurationInput = {
    environment: string | undefined
    configuredEnvironment: string | undefined
    sourceBranch: string | undefined
    sourceCommitSha: string | undefined
    checkedOutCommitSha: string | undefined
    databaseUrl: string | undefined
    caCertificate: string | undefined
    expectedDatabaseHost: string | undefined
    expectedDatabaseName: string | undefined
    expectedProjectRef: string | undefined
    advisoryLockDisabled: string | undefined
}

export type MigrationConfiguration = {
    environment: MigrationEnvironment
    sourceBranch: 'staging' | 'main'
    sourceCommitSha: string
    databaseUrl: string
    caCertificate: string
    expectedDatabaseHost: string
    expectedDatabaseName: string
    expectedProjectRef: string
}

export type MigrationFile = {
    name: string
    checksum: string
    sql: string
}

export type MigrationRecord = {
    migrationName: string
    checksum: string
    finishedAt: string | Date | null
    rolledBackAt: string | Date | null
    startedAt: string | Date | null
}

export type DatabaseIdentity = {
    databaseName: string
    schemaName: string
    roleName: string
    tlsEnabled: boolean
}

export type MigrationStatus = {
    applied: string[]
    pending: string[]
}

export class MigrationWorkflowError extends Error {
    readonly code: string
    readonly stage: string

    constructor(code: string, stage: string, message: string) {
        super(message)
        this.name = 'MigrationWorkflowError'
        this.code = code
        this.stage = stage
    }
}

function failure(code: string, stage: string, message: string): never {
    throw new MigrationWorkflowError(code, stage, message)
}

const parseDatabaseUrl = (value: string): URL => {
    try {
        return new URL(value)
    } catch {
        return failure(
            'invalid_database_url',
            'configuration',
            'The migration database URL is invalid.',
        )
    }
}

const decodeUrlValue = (value: string, label: 'database name' | 'credentials'): string => {
    try {
        return decodeURIComponent(value)
    } catch {
        return failure(
            label === 'database name' ? 'invalid_database_url' : 'invalid_credentials',
            'configuration',
            label === 'database name'
                ? 'The migration database URL contains an invalid database name.'
                : 'The migration URL credentials are invalid.',
        )
    }
}

export const validateMigrationConfiguration = (
    input: MigrationConfigurationInput,
): MigrationConfiguration => {
    if (input.environment !== 'staging' && input.environment !== 'production') {
        failure('invalid_environment', 'configuration', 'Select staging or production.')
    }
    const environment: MigrationEnvironment = input.environment
    const sourceBranch = environment === 'production' ? 'main' : 'staging'

    if (input.configuredEnvironment !== environment) {
        failure(
            'environment_mismatch',
            'configuration',
            'The selected GitHub Environment is not configured for this target.',
        )
    }
    if (input.sourceBranch !== sourceBranch) {
        failure(
            'branch_mismatch',
            'configuration',
            `The ${environment} migration must run from ${sourceBranch}.`,
        )
    }
    const sourceCommitSha = input.sourceCommitSha
    if (
        !sourceCommitSha ||
        !/^[0-9a-f]{40}$/i.test(sourceCommitSha) ||
        input.checkedOutCommitSha !== sourceCommitSha
    ) {
        failure(
            'commit_mismatch',
            'configuration',
            'The checked-out revision must match the selected full commit SHA.',
        )
    }
    if (input.advisoryLockDisabled === '1' || input.advisoryLockDisabled === 'true') {
        failure(
            'advisory_lock_disabled',
            'configuration',
            'Prisma database advisory locking must remain enabled.',
        )
    }

    const databaseUrlInput = input.databaseUrl
    const caCertificate = input.caCertificate
    const hostInput = input.expectedDatabaseHost
    const databaseNameInput = input.expectedDatabaseName
    const projectRefInput = input.expectedProjectRef
    if (
        !databaseUrlInput?.trim() ||
        !caCertificate?.trim() ||
        !hostInput?.trim() ||
        !databaseNameInput?.trim() ||
        !projectRefInput?.trim()
    ) {
        failure(
            'missing_configuration',
            'configuration',
            'Migration database credentials and expected target identity are required.',
        )
    }

    const expectedDatabaseHost = hostInput.trim().toLowerCase()
    const expectedDatabaseName = databaseNameInput.trim()
    const expectedProjectRef = projectRefInput.trim()
    if (!/^[a-z0-9][a-z0-9-]{2,62}$/.test(expectedProjectRef)) {
        failure(
            'invalid_project_ref',
            'configuration',
            'The expected Supabase project reference is invalid.',
        )
    }

    const databaseUrl = parseDatabaseUrl(databaseUrlInput)
    if (!['postgres:', 'postgresql:'].includes(databaseUrl.protocol)) {
        failure(
            'invalid_database_url',
            'configuration',
            'The migration database URL must use PostgreSQL.',
        )
    }
    if (databaseUrl.hash) {
        failure(
            'unsupported_database_options',
            'configuration',
            'The migration URL must not contain a fragment.',
        )
    }
    const databaseName = decodeUrlValue(databaseUrl.pathname.slice(1), 'database name')
    if (
        databaseUrl.hostname.toLowerCase() !== expectedDatabaseHost ||
        databaseName !== expectedDatabaseName ||
        (databaseUrl.port !== '' && databaseUrl.port !== '5432')
    ) {
        failure(
            'database_target_mismatch',
            'configuration',
            'The migration URL does not match the configured database host and name.',
        )
    }
    if (!databaseUrl.username || !databaseUrl.password) {
        failure(
            'missing_credentials',
            'configuration',
            'The migration URL must include its dedicated database credentials.',
        )
    }
    const username = decodeUrlValue(databaseUrl.username, 'credentials')
    decodeUrlValue(databaseUrl.password, 'credentials')
    if (username !== `${MIGRATION_ROLE}.${expectedProjectRef}`) {
        failure(
            'wrong_database_role',
            'configuration',
            'The migration URL must use the environment-specific dwmc_migrator account.',
        )
    }
    if (
        databaseUrl.searchParams.getAll('schema').length !== 1 ||
        databaseUrl.searchParams.get('schema') !== MIGRATION_SCHEMA
    ) {
        failure(
            'wrong_database_schema',
            'configuration',
            'The migration URL must target the dwmc schema.',
        )
    }
    if (
        databaseUrl.searchParams.getAll('sslmode').length !== 1 ||
        databaseUrl.searchParams.get('sslmode') !== 'verify-full'
    ) {
        failure(
            'tls_not_verified',
            'configuration',
            'The migration URL must use sslmode=verify-full.',
        )
    }
    if ([...databaseUrl.searchParams.keys()].some((key) => key !== 'schema' && key !== 'sslmode')) {
        failure(
            'unsupported_database_options',
            'configuration',
            'The migration URL contains an unsupported TLS or schema override.',
        )
    }
    if (
        !caCertificate.includes('-----BEGIN CERTIFICATE-----') ||
        !caCertificate.includes('-----END CERTIFICATE-----') ||
        caCertificate.includes('PRIVATE KEY')
    ) {
        failure(
            'missing_ca_certificate',
            'configuration',
            'A PEM PostgreSQL root certificate is required.',
        )
    }

    return {
        environment,
        sourceBranch,
        sourceCommitSha,
        databaseUrl: databaseUrl.toString(),
        caCertificate,
        expectedDatabaseHost,
        expectedDatabaseName,
        expectedProjectRef,
    }
}

export const assertDatabaseIdentity = (
    identity: DatabaseIdentity,
    configuration: MigrationConfiguration,
): void => {
    if (
        identity.databaseName !== configuration.expectedDatabaseName ||
        identity.schemaName !== MIGRATION_SCHEMA ||
        identity.roleName !== MIGRATION_ROLE
    ) {
        failure(
            'database_identity_mismatch',
            'database verification',
            'The connected database, schema, or role does not match the selected environment.',
        )
    }
    if (!identity.tlsEnabled) {
        failure(
            'tls_not_verified',
            'database verification',
            'The database connection did not negotiate verified TLS.',
        )
    }
}

const splitSqlStatements = (sql: string): string[] => {
    const statements: string[] = []
    let statement = ''
    let index = 0
    let state: 'normal' | 'single' | 'double' | 'line-comment' | 'block-comment' | 'dollar' =
        'normal'
    let dollarTerminator = ''

    while (index < sql.length) {
        const char = sql[index]!
        const next = sql[index + 1]

        if (state === 'line-comment') {
            if (char === '\n') {
                statement += ' '
                state = 'normal'
            }
            index += 1
            continue
        }
        if (state === 'block-comment') {
            if (char === '*' && next === '/') {
                statement += ' '
                state = 'normal'
                index += 2
            } else {
                index += 1
            }
            continue
        }
        if (state === 'single') {
            statement += char
            if (char === "'" && next === "'") {
                statement += next
                index += 2
            } else if (char === "'") {
                state = 'normal'
                index += 1
            } else if (char === '\\' && next) {
                statement += next
                index += 2
            } else {
                index += 1
            }
            continue
        }
        if (state === 'double') {
            statement += char
            if (char === '"' && next === '"') {
                statement += next
                index += 2
            } else if (char === '"') {
                state = 'normal'
                index += 1
            } else {
                index += 1
            }
            continue
        }
        if (state === 'dollar') {
            if (sql.startsWith(dollarTerminator, index)) {
                statement += dollarTerminator
                index += dollarTerminator.length
                state = 'normal'
            } else {
                statement += char
                index += 1
            }
            continue
        }
        if (char === '-' && next === '-') {
            state = 'line-comment'
            index += 2
            continue
        }
        if (char === '/' && next === '*') {
            state = 'block-comment'
            index += 2
            continue
        }
        if (char === "'") {
            state = 'single'
            statement += char
            index += 1
            continue
        }
        if (char === '"') {
            state = 'double'
            statement += char
            index += 1
            continue
        }
        if (char === '$') {
            const tag = /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/.exec(sql.slice(index))?.[0]
            if (tag) {
                state = 'dollar'
                dollarTerminator = tag
                statement += tag
                index += tag.length
                continue
            }
        }
        if (char === ';') {
            if (statement.trim()) statements.push(statement.trim())
            statement = ''
            index += 1
            continue
        }
        statement += char
        index += 1
    }

    if (
        state === 'block-comment' ||
        state === 'single' ||
        state === 'double' ||
        state === 'dollar'
    ) {
        failure(
            'ambiguous_migration_sql',
            'migration safety analysis',
            'A pending migration contains SQL that cannot be parsed conservatively.',
        )
    }
    if (statement.trim()) statements.push(statement.trim())
    return statements
}

const ADDITIVE_STATEMENT_PATTERNS = [
    /^CREATE TYPE (?:(?:"dwmc")\.)?"[A-Za-z_][A-Za-z0-9_]*" AS ENUM \(\s*'(?:[^']|'')*'(?:\s*,\s*'(?:[^']|'')*')*\s*\)$/i,
    /^ALTER TABLE (?:(?:"dwmc")\.)?"[A-Za-z_][A-Za-z0-9_]*" ADD COLUMN "[A-Za-z_][A-Za-z0-9_]*" (?:BOOLEAN|BYTEA|DATE|DOUBLE PRECISION|INTEGER|JSON|JSONB|BIGINT|REAL|SMALLINT|TEXT|TIME(?:\(\d+\))?(?: WITH TIME ZONE| WITHOUT TIME ZONE)?|TIMESTAMP(?:\(\d+\))?(?: WITH TIME ZONE| WITHOUT TIME ZONE)?|TIMESTAMPTZ|UUID|(?:DECIMAL|NUMERIC)\(\d+(?:\s*,\s*\d+)?\)|(?:CHARACTER VARYING|VARCHAR)\(\d+\)|"(?:[^"]|"")+")$/i,
]

export const assertMigrationSqlSafe = (migration: MigrationFile): void => {
    const statements = splitSqlStatements(migration.sql)
    if (
        statements.length === 0 ||
        statements.some((statement) => {
            const normalized = statement.replace(/\s+/g, ' ').trim()
            return !ADDITIVE_STATEMENT_PATTERNS.some((pattern) => pattern.test(normalized))
        })
    ) {
        failure(
            'unsafe_pending_migration',
            'migration safety analysis',
            `Pending migration ${migration.name} contains unsupported or potentially destructive SQL; a separate reviewed procedure is required.`,
        )
    }
}

const readMigrationStatus = (
    migrationFiles: MigrationFile[],
    records: MigrationRecord[],
    checkPendingSql: boolean,
): MigrationStatus => {
    const names = migrationFiles.map(({ name }) => name)
    if (
        migrationFiles.length === 0 ||
        names.some((name) => !/^\d{14}_[a-z0-9][a-z0-9_-]*$/.test(name)) ||
        new Set(names).size !== names.length
    ) {
        failure(
            'invalid_migration_files',
            'migration history verification',
            'The checked-out migration directory is empty or contains invalid or duplicate identifiers.',
        )
    }
    if (records.length === 0) {
        failure(
            'missing_migration_history',
            'migration history verification',
            'The database has no applied baseline migration; a separately reviewed baseline is required.',
        )
    }

    const filesByName = new Map(migrationFiles.map((migration) => [migration.name, migration]))
    const activeByName = new Map<string, MigrationRecord>()
    for (const record of records) {
        if (record.rolledBackAt || !record.finishedAt) {
            failure(
                'unsafe_migration_history',
                'migration history verification',
                'The database has a failed, unresolved, or rolled-back migration; operator recovery is required.',
            )
        }
        if (activeByName.has(record.migrationName)) {
            failure(
                'divergent_migration_history',
                'migration history verification',
                'The database contains duplicate migration history entries.',
            )
        }
        const migration = filesByName.get(record.migrationName)
        if (!migration || record.checksum.toLowerCase() !== migration.checksum.toLowerCase()) {
            failure(
                'divergent_migration_history',
                'migration history verification',
                'The database migration history does not match the checked-out migration files.',
            )
        }
        activeByName.set(record.migrationName, record)
    }

    const orderedFiles = [...migrationFiles].sort((left, right) =>
        left.name.localeCompare(right.name),
    )
    const applied = orderedFiles
        .filter((migration) => activeByName.has(migration.name))
        .map(({ name }) => name)
    const pending = orderedFiles
        .filter((migration) => !activeByName.has(migration.name))
        .map(({ name }) => name)

    if (
        applied.length > 0 &&
        orderedFiles.slice(0, applied.length).some(({ name }) => !activeByName.has(name))
    ) {
        failure(
            'divergent_migration_history',
            'migration history verification',
            'Applied migrations are not a contiguous prefix of the checked-out history.',
        )
    }

    if (checkPendingSql) {
        for (const name of pending) {
            assertMigrationSqlSafe(filesByName.get(name)!)
        }
    }
    return { applied, pending }
}

export const inspectMigrationHistory = (
    migrationFiles: MigrationFile[],
    records: MigrationRecord[],
): MigrationStatus => readMigrationStatus(migrationFiles, records, false)

export const analyzeMigrationHistory = (
    migrationFiles: MigrationFile[],
    records: MigrationRecord[],
): MigrationStatus => readMigrationStatus(migrationFiles, records, true)

export const checksumMigrationSql = (sql: string): string =>
    createHash('sha256').update(sql, 'utf8').digest('hex')

export const formatMigrationReport = (report: {
    environment: MigrationEnvironment
    sourceCommitSha: string
    before?: MigrationStatus
    after?: MigrationStatus
    appliedMigrations?: string[]
    databaseIdentityVerified: boolean
    tlsVerified: boolean
    result: 'success' | 'blocked'
    failureStage?: string
    failureCode?: string
}): string => {
    const list = (items: string[]) =>
        items.length > 0 ? items.map((name) => `\`${name}\``).join(', ') : 'none'
    const status = (value: MigrationStatus | undefined) =>
        value ? `${list(value.applied)} applied; ${list(value.pending)} pending` : 'not verified'
    return [
        '## Database migration report',
        '',
        `- Environment: ${report.environment}`,
        `- Validated source commit: \`${report.sourceCommitSha}\``,
        `- Migration status before: ${status(report.before)}`,
        `- Applied migration identifiers: ${list(report.appliedMigrations ?? [])}`,
        `- Migration status after: ${status(report.after)}`,
        `- TLS verification: ${report.tlsVerified ? 'passed' : 'not verified'}`,
        `- Database identity verification: ${report.databaseIdentityVerified ? 'passed' : 'not verified'}`,
        `- Final result: **${report.result}**`,
        ...(report.failureStage ? [`- Failure stage: ${report.failureStage}`] : []),
        ...(report.failureCode ? [`- Failure code: \`${report.failureCode}\``] : []),
        '',
    ].join('\n')
}
