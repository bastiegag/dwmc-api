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
        const before = inspectMigrationHistory(migrations, beforeRecords)
        progress.before = before
        publishProgress()
        analyzeMigrationHistory(migrations, beforeRecords)

        const preflight = await runPrismaCommand('status')
        assertStatusResult(preflight, before.pending.length > 0, 'pre-migration status')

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
        const after = analyzeMigrationHistory(migrations, afterRecords)
        const previouslyApplied = new Set(before.applied)
        progress.after = after
        progress.appliedMigrations = after.applied.filter((name) => !previouslyApplied.has(name))
        publishProgress()

        const postflight = await runPrismaCommand('status')
        assertStatusResult(postflight, after.pending.length > 0, 'post-migration status')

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
    hasPendingMigrations: boolean,
    stage: string,
): void => {
    if (result.exitCode === 0) return

    const output = `${result.stdout}\n${result.stderr}`
    if (hasPendingMigrations && /pending|not yet been applied|not been applied/i.test(output)) {
        return
    }
    throw new MigrationWorkflowError(
        'migration_status_failed',
        stage,
        'Prisma migration status reported an error or divergent history.',
    )
}
