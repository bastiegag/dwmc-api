import {
    analyzeMigrationHistory,
    assertDatabaseIdentity,
    inspectMigrationHistory,
    MigrationWorkflowError,
    type DatabaseIdentity,
    type MigrationConfiguration,
    type MigrationFile,
    type MigrationRecord,
    type MigrationStatus,
} from './migration-safety.js'

export type MigrationDatabaseClient = {
    readIdentity: () => Promise<DatabaseIdentity>
    readMigrationHistory: () => Promise<MigrationRecord[]>
    disconnect: () => Promise<void>
}

export type PrismaCommandResult = {
    exitCode: number
    stdout: string
    stderr: string
}

export type MigrationReport = {
    environment: MigrationConfiguration['environment']
    sourceCommitSha: string
    before: MigrationStatus
    after: MigrationStatus
    appliedMigrations: string[]
    databaseIdentityVerified: boolean
    tlsVerified: boolean
    result: 'success'
}

export type MigrationProgress = {
    before?: MigrationStatus
    after?: MigrationStatus
    appliedMigrations: string[]
    databaseIdentityVerified: boolean
    tlsVerified: boolean
}

export const runMigrationWorkflow = async ({
    configuration,
    migrations,
    connect,
    runPrismaCommand,
    onProgress,
}: {
    configuration: MigrationConfiguration
    migrations: MigrationFile[]
    connect: (databaseUrl: string) => Promise<MigrationDatabaseClient>
    runPrismaCommand: (command: 'status' | 'deploy') => Promise<PrismaCommandResult>
    onProgress?: (progress: MigrationProgress) => void
}): Promise<MigrationReport> => {
    const progress: MigrationProgress = {
        appliedMigrations: [],
        databaseIdentityVerified: false,
        tlsVerified: false,
    }
    const publishProgress = () => onProgress?.({ ...progress })

    let database: MigrationDatabaseClient
    try {
        database = await connect(configuration.databaseUrl)
    } catch {
        throw new MigrationWorkflowError(
            'database_connection_failed',
            'database connection',
            'Could not establish a verified connection to the selected database.',
        )
    }

    try {
        const beforeIdentity = await readIdentity(database)
        assertDatabaseIdentity(beforeIdentity, configuration)
        progress.databaseIdentityVerified = true
        progress.tlsVerified = true
        publishProgress()

        const beforeRecords = await readMigrationHistory(database)
        const beforeHistorySnapshot = snapshotMigrationHistory(beforeRecords)
        const before = inspectMigrationHistory(migrations, beforeRecords)
        progress.before = before
        publishProgress()
        analyzeMigrationHistory(migrations, beforeRecords)

        const preflight = await runPrismaCommand('status')
        assertStatusResult(preflight, migrations, before, 'pre-migration status')

        progress.databaseIdentityVerified = false
        progress.tlsVerified = false
        publishProgress()
        const immediateIdentity = await readIdentity(database)
        assertDatabaseIdentity(immediateIdentity, configuration)
        const immediateRecords = await readMigrationHistory(database)
        if (
            !sameDatabaseIdentity(beforeIdentity, immediateIdentity) ||
            snapshotMigrationHistory(immediateRecords) !== beforeHistorySnapshot
        ) {
            throw new MigrationWorkflowError(
                'migration_preflight_changed',
                'migration preflight',
                'Database identity or migration history changed after preflight; no migration was started.',
            )
        }
        analyzeMigrationHistory(migrations, immediateRecords)
        progress.databaseIdentityVerified = true
        progress.tlsVerified = true
        publishProgress()

        const deploy = await runPrismaCommand('deploy')
        progress.databaseIdentityVerified = false
        progress.tlsVerified = false
        publishProgress()
        const afterIdentity = await readIdentity(database)
        assertDatabaseIdentity(afterIdentity, configuration)
        progress.databaseIdentityVerified = true
        progress.tlsVerified = true
        publishProgress()
        const afterRecords = await readMigrationHistory(database)
        const previouslyApplied = new Set(before.applied)
        const migrationNames = new Set(migrations.map(({ name }) => name))
        const observedCompleted = new Set(
            afterRecords
                .filter(
                    (record) =>
                        record.finishedAt !== null &&
                        record.rolledBackAt === null &&
                        migrationNames.has(record.migrationName),
                )
                .map(({ migrationName }) => migrationName),
        )
        progress.appliedMigrations = migrations
            .filter(({ name }) => observedCompleted.has(name) && !previouslyApplied.has(name))
            .map(({ name }) => name)
        publishProgress()
        const after = analyzeMigrationHistory(migrations, afterRecords)
        progress.after = after
        publishProgress()

        const postflight = await runPrismaCommand('status')
        assertStatusResult(postflight, migrations, after, 'post-migration status')

        if (deploy.exitCode !== 0) {
            throw new MigrationWorkflowError(
                'migration_deploy_failed',
                'migration execution',
                'Prisma migrate deploy failed; inspect the reported database state and do not retry until reviewed.',
            )
        }
        if (after.pending.length > 0) {
            throw new MigrationWorkflowError(
                'pending_migrations_after_deploy',
                'post-migration verification',
                'Pending migrations remain after Prisma migrate deploy.',
            )
        }

        return {
            environment: configuration.environment,
            sourceCommitSha: configuration.sourceCommitSha,
            before,
            after,
            appliedMigrations: progress.appliedMigrations,
            databaseIdentityVerified: progress.databaseIdentityVerified,
            tlsVerified: progress.tlsVerified,
            result: 'success',
        }
    } finally {
        await database.disconnect()
    }
}

const readIdentity = async (database: MigrationDatabaseClient): Promise<DatabaseIdentity> => {
    try {
        return await database.readIdentity()
    } catch {
        throw new MigrationWorkflowError(
            'database_identity_unavailable',
            'database verification',
            'Database identity or TLS verification could not be completed.',
        )
    }
}

const readMigrationHistory = async (
    database: MigrationDatabaseClient,
): Promise<MigrationRecord[]> => {
    try {
        return await database.readMigrationHistory()
    } catch {
        throw new MigrationWorkflowError(
            'migration_history_unavailable',
            'migration history verification',
            'Prisma migration history could not be read; preserve the database and investigate.',
        )
    }
}

const assertStatusResult = (
    result: PrismaCommandResult,
    migrations: MigrationFile[],
    status: MigrationStatus,
    stage: string,
): void => {
    const fail = () => {
        throw new MigrationWorkflowError(
            'migration_status_failed',
            stage,
            'Prisma migration status reported an error or divergent history.',
        )
    }
    const diagnostics = result.stderr
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
    if (
        diagnostics.some(
            (line) =>
                !/^Loaded Prisma config from .+$/.test(line) &&
                !/^Prisma schema loaded from .+$/.test(line),
        )
    ) {
        fail()
    }

    const output = result.stdout
        .replace(/\r\n/g, '\n')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
    const migrationCount = `${migrations.length} migration${migrations.length === 1 ? '' : 's'} found in prisma/migrations`
    const datasourceLine = output[0]
    if (
        !datasourceLine?.startsWith('Datasource "db": PostgreSQL database ') ||
        output[1] !== migrationCount
    ) {
        fail()
    }

    if (status.pending.length === 0) {
        if (
            result.exitCode === 0 &&
            output.length === 3 &&
            output[2] === 'Database schema is up to date!'
        ) {
            return
        }
        fail()
    }

    const expectedOutput = [
        datasourceLine,
        migrationCount,
        `Following migration${status.pending.length === 1 ? '' : 's'} have not yet been applied:`,
        ...status.pending,
        'To apply migrations in development run prisma migrate dev.',
        'To apply migrations in production run prisma migrate deploy.',
    ]
    if (
        result.exitCode === 1 &&
        output.length === expectedOutput.length &&
        output.every((line, index) => line === expectedOutput[index])
    ) {
        return
    }
    fail()
}

const sameDatabaseIdentity = (left: DatabaseIdentity, right: DatabaseIdentity): boolean =>
    left.databaseName === right.databaseName &&
    left.schemaName === right.schemaName &&
    left.roleName === right.roleName &&
    left.tlsEnabled === right.tlsEnabled

const snapshotMigrationHistory = (records: MigrationRecord[]): string =>
    JSON.stringify(
        [...records]
            .sort((left, right) => left.migrationName.localeCompare(right.migrationName))
            .map((record) => ({
                migrationName: record.migrationName,
                checksum: record.checksum,
                finishedAt: record.finishedAt === null ? null : String(record.finishedAt),
                rolledBackAt: record.rolledBackAt === null ? null : String(record.rolledBackAt),
                startedAt: record.startedAt === null ? null : String(record.startedAt),
            })),
    )
