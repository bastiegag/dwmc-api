import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile, appendFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createPrismaClient } from '../db/create-prisma-client.js'
import { createMigrationDatabase } from './database.js'
import {
    checksumMigrationSql,
    formatMigrationReport,
    MigrationWorkflowError,
    validateMigrationConfiguration,
    type MigrationConfiguration,
    type MigrationFile,
} from './migration-safety.js'
import { runMigrationWorkflow, type MigrationProgress } from './runner.js'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

const loadMigrations = async (directory: string): Promise<MigrationFile[]> => {
    const entries = await readdir(directory, { withFileTypes: true })
    const migrationDirectories = entries.filter((entry) => entry.isDirectory())
    const migrations = await Promise.all(
        migrationDirectories.map(async ({ name }) => {
            const sql = await readFile(join(directory, name, 'migration.sql'), 'utf8')
            return { name, sql, checksum: checksumMigrationSql(sql) }
        }),
    )
    return migrations.sort((left, right) => left.name.localeCompare(right.name))
}

const migrationConfigurationFromEnvironment = async (
    environment: NodeJS.ProcessEnv,
): Promise<MigrationConfiguration> => {
    let checkedOutCommitSha: string | undefined
    try {
        const result = spawnSync('git', ['rev-parse', 'HEAD'], {
            cwd: projectRoot,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
        })
        if (result.status === 0) checkedOutCommitSha = result.stdout.trim()
    } catch {
        checkedOutCommitSha = undefined
    }

    return validateMigrationConfiguration({
        environment: environment['DEPLOYMENT_ENV'],
        configuredEnvironment: environment['MIGRATION_ENVIRONMENT'],
        sourceBranch: environment['DEPLOYMENT_SOURCE_BRANCH'],
        sourceCommitSha: environment['DEPLOYMENT_SOURCE_SHA'],
        checkedOutCommitSha,
        databaseUrl: environment['MIGRATION_DATABASE_URL'],
        caCertificate: environment['MIGRATION_CA_CERT'],
        expectedDatabaseHost: environment['MIGRATION_EXPECTED_DB_HOST'],
        expectedDatabaseName: environment['MIGRATION_EXPECTED_DB_NAME'],
        expectedProjectRef: environment['MIGRATION_EXPECTED_PROJECT_REF'],
        advisoryLockDisabled: environment['PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK'],
    })
}

export const createMigrationConnectionUrls = (
    configuration: MigrationConfiguration,
    caFile: string,
): { adapterDatabaseUrl: string; cliDatabaseUrl: string } => {
    const adapterUrl = new URL(configuration.databaseUrl)
    adapterUrl.searchParams.set('sslrootcert', caFile)

    const cliUrl = new URL(configuration.databaseUrl)
    cliUrl.searchParams.set('sslmode', 'require')
    cliUrl.searchParams.set('sslcert', caFile)
    cliUrl.searchParams.set('sslaccept', 'strict')
    return {
        adapterDatabaseUrl: adapterUrl.toString(),
        cliDatabaseUrl: cliUrl.toString(),
    }
}

const prepareDatabaseUrls = async (
    configuration: MigrationConfiguration,
): Promise<{
    adapterDatabaseUrl: string
    cliDatabaseUrl: string
    directory: string
}> => {
    const directory = await mkdtemp(join(tmpdir(), 'dwmc-database-migration-'))
    try {
        const caFile = join(directory, 'postgres-ca.pem')
        await writeFile(caFile, configuration.caCertificate, { mode: 0o600 })
        return {
            ...createMigrationConnectionUrls(configuration, caFile),
            directory,
        }
    } catch {
        await rm(directory, { recursive: true, force: true })
        throw new MigrationWorkflowError(
            'certificate_setup_failed',
            'TLS setup',
            'Could not prepare the PostgreSQL root certificate securely.',
        )
    }
}

const createPrismaCommandRunner = (
    databaseUrl: string,
): ((
    command: 'status' | 'deploy',
) => Promise<{ exitCode: number; stdout: string; stderr: string }>) => {
    const executable = join(projectRoot, 'node_modules/prisma/build/index.js')
    return async (command) => {
        const result = spawnSync(process.execPath, [executable, 'migrate', command], {
            cwd: projectRoot,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            env: {
                PATH: process.env['PATH'] ?? '',
                HOME: process.env['HOME'] ?? tmpdir(),
                TMPDIR: process.env['TMPDIR'] ?? tmpdir(),
                NODE_ENV: 'production',
                CI: 'true',
                DATABASE_URL: databaseUrl,
            },
            maxBuffer: 8 * 1024 * 1024,
        })
        if (result.error) {
            throw new MigrationWorkflowError(
                'prisma_command_unavailable',
                'Prisma CLI',
                'The repository-pinned Prisma CLI could not be started.',
            )
        }
        return {
            exitCode: result.status ?? 1,
            stdout: result.stdout ?? '',
            stderr: result.stderr ?? '',
        }
    }
}

const appendSummary = async (summaryPath: string | undefined, markdown: string): Promise<void> => {
    if (!summaryPath) return
    await appendFile(summaryPath, markdown, { encoding: 'utf8', mode: 0o600 })
}

export const main = async (environment = process.env): Promise<void> => {
    let configuration: MigrationConfiguration | undefined
    let progress: MigrationProgress = {
        appliedMigrations: [],
        databaseIdentityVerified: false,
        tlsVerified: false,
    }
    let certificateDirectory: string | undefined
    try {
        configuration = await migrationConfigurationFromEnvironment(environment)
        let migrations: MigrationFile[]
        try {
            migrations = await loadMigrations(join(projectRoot, 'prisma/migrations'))
        } catch {
            throw new MigrationWorkflowError(
                'migration_files_unavailable',
                'migration loading',
                'The checked-out migration files could not be read.',
            )
        }
        const prepared = await prepareDatabaseUrls(configuration)
        certificateDirectory = prepared.directory
        const prisma = createPrismaClient(prepared.adapterDatabaseUrl)
        try {
            await prisma.$connect()
        } catch {
            throw new MigrationWorkflowError(
                'database_connection_failed',
                'database connection',
                'Could not establish a verified connection to the selected database.',
            )
        }

        const result = await runMigrationWorkflow({
            configuration,
            migrations,
            connect: async () => createMigrationDatabase(prisma),
            runPrismaCommand: createPrismaCommandRunner(prepared.cliDatabaseUrl),
            onProgress: (nextProgress) => {
                progress = nextProgress
            },
        })
        const report = formatMigrationReport(result)
        await appendSummary(environment['GITHUB_STEP_SUMMARY'], report)
        console.log(report)
    } catch (error) {
        const workflowError =
            error instanceof MigrationWorkflowError
                ? error
                : new MigrationWorkflowError(
                      'unexpected_failure',
                      'migration workflow',
                      'The migration workflow stopped unexpectedly; sensitive details were redacted.',
                  )
        const blockedReport = configuration
            ? formatMigrationReport({
                  environment: configuration.environment,
                  sourceCommitSha: configuration.sourceCommitSha,
                  before: progress.before,
                  after: progress.after,
                  appliedMigrations: progress.appliedMigrations,
                  databaseIdentityVerified: progress.databaseIdentityVerified,
                  tlsVerified: progress.tlsVerified,
                  result: 'blocked',
                  failureStage: workflowError.stage,
                  failureCode: workflowError.code,
              })
            : [
                  '## Database migration report',
                  '',
                  '- Environment and source revision: not validated',
                  '- Database identity verification: not verified',
                  '- TLS verification: not verified',
                  '- Final result: **blocked**',
                  `- Failure stage: ${workflowError.stage}`,
                  `- Failure code: \`${workflowError.code}\``,
                  '',
              ].join('\n')
        await appendSummary(environment['GITHUB_STEP_SUMMARY'], blockedReport)
        console.error(
            `Database migration blocked (${workflowError.code} at ${workflowError.stage}): ${workflowError.message}`,
        )
        process.exitCode = 1
    } finally {
        if (certificateDirectory) {
            await rm(certificateDirectory, { recursive: true, force: true })
        }
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    await main()
}
