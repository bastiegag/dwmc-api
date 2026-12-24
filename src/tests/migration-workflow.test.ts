import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
    analyzeMigrationHistory,
    assertDatabaseIdentity,
    checksumMigrationSql,
    formatMigrationReport,
    MigrationWorkflowError,
    validateMigrationConfiguration,
    type MigrationConfigurationInput,
    type MigrationFile,
} from '../migration-workflow/migration-safety.js'
import { runMigrationWorkflow } from '../migration-workflow/runner.js'

const sourceCommitSha = 'a'.repeat(40)
const safeSql = 'ALTER TABLE "Account" ADD COLUMN "memo" TEXT;'
const baselineSql = 'CREATE TYPE "MigrationTestStatus" AS ENUM (\'BASELINE\');'
const baselineMigration: MigrationFile = {
    name: '20260101000000_test_baseline',
    sql: baselineSql,
    checksum: checksumMigrationSql(baselineSql),
}
const safeMigration: MigrationFile = {
    name: '20270101000000_add_account_memo',
    sql: safeSql,
    checksum: checksumMigrationSql(safeSql),
}

const configurationInput = (
    overrides: Partial<MigrationConfigurationInput> = {},
): MigrationConfigurationInput => ({
    environment: 'staging',
    configuredEnvironment: 'staging',
    sourceBranch: 'staging',
    sourceCommitSha,
    checkedOutCommitSha: sourceCommitSha,
    databaseUrl:
        'postgresql://dwmc_migrator.abc123:synthetic-password@db.example.test:5432/postgres?schema=dwmc&sslmode=verify-full',
    caCertificate: '-----BEGIN CERTIFICATE-----\nsynthetic\n-----END CERTIFICATE-----',
    expectedDatabaseHost: 'db.example.test',
    expectedDatabaseName: 'postgres',
    expectedProjectRef: 'abc123',
    advisoryLockDisabled: undefined,
    ...overrides,
})

const getConfiguration = (overrides: Partial<MigrationConfigurationInput> = {}) =>
    validateMigrationConfiguration(configurationInput(overrides))

const identity = {
    databaseName: 'postgres',
    schemaName: 'dwmc',
    roleName: 'dwmc_migrator',
    tlsEnabled: true,
}

describe('database migration configuration', () => {
    it.each([
        [{ databaseUrl: undefined }, 'missing_configuration'],
        [{ caCertificate: undefined }, 'missing_configuration'],
        [{ environment: 'preview' }, 'invalid_environment'],
        [{ configuredEnvironment: 'production' }, 'environment_mismatch'],
        [{ sourceBranch: 'main' }, 'branch_mismatch'],
        [{ sourceCommitSha: 'bad-sha' }, 'commit_mismatch'],
        [{ checkedOutCommitSha: 'b'.repeat(40) }, 'commit_mismatch'],
        [
            {
                databaseUrl:
                    'postgresql://dwmc_migrator.abc123:synthetic-password@wrong.example.test:5432/postgres?schema=dwmc&sslmode=verify-full',
            },
            'database_target_mismatch',
        ],
        [
            {
                databaseUrl:
                    'postgresql://runtime.abc123:synthetic-password@db.example.test:5432/postgres?schema=dwmc&sslmode=verify-full',
            },
            'wrong_database_role',
        ],
        [
            {
                databaseUrl:
                    'postgresql://dwmc_migrator.abc123:synthetic-password@db.example.test:5432/postgres?schema=public&sslmode=verify-full',
            },
            'wrong_database_schema',
        ],
        [
            {
                databaseUrl:
                    'postgresql://dwmc_migrator.abc123:synthetic-password@db.example.test:5432/postgres?schema=dwmc&schema=public&sslmode=verify-full',
            },
            'wrong_database_schema',
        ],
        [
            {
                databaseUrl:
                    'postgresql://dwmc_migrator.abc123:synthetic-password@db.example.test:5432/postgres?schema=dwmc&sslmode=require',
            },
            'tls_not_verified',
        ],
        [{ advisoryLockDisabled: '1' }, 'advisory_lock_disabled'],
    ])('rejects invalid configuration with code %s', (overrides, expectedCode) => {
        expect(() => getConfiguration(overrides)).toThrowError(
            expect.objectContaining({ code: expectedCode }),
        )
    })

    it('requires production deployments to use main', () => {
        expect(() =>
            getConfiguration({
                environment: 'production',
                configuredEnvironment: 'production',
                sourceBranch: 'staging',
            }),
        ).toThrowError(expect.objectContaining({ code: 'branch_mismatch' }))
    })

    it.each([
        [{ ...identity, databaseName: 'other' }],
        [{ ...identity, schemaName: 'public' }],
        [{ ...identity, roleName: 'dwmc_runtime' }],
        [{ ...identity, tlsEnabled: false }],
    ])('rejects an unexpected live database identity %o', (databaseIdentity) => {
        expect(() => assertDatabaseIdentity(databaseIdentity, getConfiguration())).toThrow(
            MigrationWorkflowError,
        )
    })
})

describe('migration history and SQL safety', () => {
    it('permits a narrowly additive nullable column migration', () => {
        expect(
            analyzeMigrationHistory(
                [baselineMigration, safeMigration],
                [
                    {
                        migrationName: baselineMigration.name,
                        checksum: baselineMigration.checksum,
                        finishedAt: new Date(),
                        rolledBackAt: null,
                        startedAt: new Date(),
                    },
                ],
            ),
        ).toEqual({
            applied: [baselineMigration.name],
            pending: [safeMigration.name],
        })
    })

    it('requires an applied baseline before considering pending migrations', () => {
        expect(() => analyzeMigrationHistory([safeMigration], [])).toThrowError(
            expect.objectContaining({ code: 'missing_migration_history' }),
        )
    })

    it.each([
        'DROP TABLE "Account";',
        'UPDATE "Account" SET "memo" = \'x\';',
        'DO $$ BEGIN INSERT INTO "Account" ("id") VALUES (\'x\'); END $$;',
        'ALTER TABLE "Account" ADD COLUMN "memo" TEXT NOT NULL;',
        'CREATE INDEX "Account_memo_idx" ON "Account" ("memo");',
    ])('blocks unsupported or destructive pending SQL: %s', (sql) => {
        const migration = {
            ...safeMigration,
            sql,
            checksum: checksumMigrationSql(sql),
        }
        expect(() =>
            analyzeMigrationHistory(
                [baselineMigration, migration],
                [
                    {
                        migrationName: baselineMigration.name,
                        checksum: baselineMigration.checksum,
                        finishedAt: new Date(),
                        rolledBackAt: null,
                        startedAt: new Date(),
                    },
                ],
            ),
        ).toThrowError(expect.objectContaining({ code: 'unsafe_pending_migration' }))
    })

    it('rejects failed and rolled-back migration records', () => {
        for (const record of [
            {
                migrationName: safeMigration.name,
                checksum: safeMigration.checksum,
                finishedAt: null,
                rolledBackAt: null,
                startedAt: new Date(),
            },
            {
                migrationName: safeMigration.name,
                checksum: safeMigration.checksum,
                finishedAt: null,
                rolledBackAt: new Date(),
                startedAt: new Date(),
            },
        ]) {
            expect(() => analyzeMigrationHistory([safeMigration], [record])).toThrowError(
                expect.objectContaining({ code: 'unsafe_migration_history' }),
            )
        }
    })

    it('rejects unknown, checksum-divergent, duplicate, and out-of-order histories', () => {
        const appliedRecord = {
            migrationName: safeMigration.name,
            checksum: safeMigration.checksum,
            finishedAt: new Date(),
            rolledBackAt: null,
            startedAt: new Date(),
        }
        expect(() =>
            analyzeMigrationHistory(
                [safeMigration],
                [{ ...appliedRecord, checksum: '0'.repeat(64) }],
            ),
        ).toThrowError(expect.objectContaining({ code: 'divergent_migration_history' }))
        expect(() =>
            analyzeMigrationHistory(
                [safeMigration],
                [appliedRecord, { ...appliedRecord, startedAt: new Date() }],
            ),
        ).toThrowError(expect.objectContaining({ code: 'divergent_migration_history' }))

        const earlier = { ...safeMigration, name: '20260101000000_earlier' }
        expect(() =>
            analyzeMigrationHistory([earlier, safeMigration], [appliedRecord]),
        ).toThrowError(expect.objectContaining({ code: 'divergent_migration_history' }))
    })

    it('recognizes an already-applied history without pending migrations', () => {
        expect(
            analyzeMigrationHistory(
                [safeMigration],
                [
                    {
                        migrationName: safeMigration.name,
                        checksum: safeMigration.checksum,
                        finishedAt: new Date(),
                        rolledBackAt: null,
                        startedAt: new Date(),
                    },
                ],
            ),
        ).toEqual({ applied: [safeMigration.name], pending: [] })
    })
})

describe('migration execution', () => {
    it('runs and verifies a safe migration, reporting only sanitized identifiers', async () => {
        const config = getConfiguration()
        const records: Array<{
            migrationName: string
            checksum: string
            finishedAt: Date | null
            rolledBackAt: null
            startedAt: Date
        }> = [
            {
                migrationName: baselineMigration.name,
                checksum: baselineMigration.checksum,
                finishedAt: new Date(),
                rolledBackAt: null,
                startedAt: new Date(),
            },
        ]
        const runPrismaCommand = vi.fn(async (command: 'status' | 'deploy') => {
            if (command === 'deploy') {
                records.push({
                    migrationName: safeMigration.name,
                    checksum: safeMigration.checksum,
                    finishedAt: new Date(),
                    rolledBackAt: null,
                    startedAt: new Date(),
                })
            }
            if (command === 'status' && records.length === 0) {
                return {
                    exitCode: 1,
                    stdout: 'One migration has not yet been applied.',
                    stderr: '',
                }
            }
            return { exitCode: 0, stdout: '', stderr: '' }
        })
        const report = await runMigrationWorkflow({
            configuration: config,
            migrations: [baselineMigration, safeMigration],
            connect: async () => ({
                readIdentity: async () => identity,
                readMigrationHistory: async () => records,
                disconnect: async () => undefined,
            }),
            runPrismaCommand,
        })

        expect(report.appliedMigrations).toEqual([safeMigration.name])
        expect(report.after.pending).toEqual([])
        expect(report.databaseIdentityVerified).toBe(true)
        expect(report.tlsVerified).toBe(true)
        expect(runPrismaCommand.mock.calls.map(([command]) => command)).toEqual([
            'status',
            'deploy',
            'status',
        ])
        const output = formatMigrationReport(report)
        expect(output).not.toContain('synthetic-password')
        expect(output).not.toContain('db.example.test')
        expect(output).toContain(sourceCommitSha)
    })

    it('treats an already-applied migration as a verified no-op', async () => {
        const config = getConfiguration()
        const record = {
            migrationName: safeMigration.name,
            checksum: safeMigration.checksum,
            finishedAt: new Date(),
            rolledBackAt: null,
            startedAt: new Date(),
        }
        const runPrismaCommand = vi.fn(async (_command: 'status' | 'deploy') => ({
            exitCode: 0,
            stdout: '',
            stderr: '',
        }))
        const report = await runMigrationWorkflow({
            configuration: config,
            migrations: [safeMigration],
            connect: async () => ({
                readIdentity: async () => identity,
                readMigrationHistory: async () => [record],
                disconnect: async () => undefined,
            }),
            runPrismaCommand,
        })

        expect(report.appliedMigrations).toEqual([])
        expect(report.before).toEqual({ applied: [safeMigration.name], pending: [] })
        expect(report.after).toEqual(report.before)
        expect(runPrismaCommand.mock.calls.map(([command]) => command)).toEqual([
            'status',
            'deploy',
            'status',
        ])
    })

    it('does not execute an unsafe migration or mutate existing history', async () => {
        const config = getConfiguration()
        const unsafe = {
            ...safeMigration,
            sql: 'DELETE FROM "Account";',
            checksum: checksumMigrationSql('DELETE FROM "Account";'),
        }
        const previousMigration = {
            ...safeMigration,
            name: '20260101000000_previous',
        }
        const existingRecord = {
            migrationName: previousMigration.name,
            checksum: previousMigration.checksum,
            finishedAt: new Date(),
            rolledBackAt: null,
            startedAt: new Date(),
        }
        const records = [existingRecord]
        const runPrismaCommand = vi.fn()
        const onProgress = vi.fn()
        await expect(
            runMigrationWorkflow({
                configuration: config,
                migrations: [previousMigration, unsafe],
                connect: async () => ({
                    readIdentity: async () => identity,
                    readMigrationHistory: async () => records,
                    disconnect: async () => undefined,
                }),
                runPrismaCommand,
                onProgress,
            }),
        ).rejects.toThrowError(expect.objectContaining({ code: 'unsafe_pending_migration' }))
        expect(runPrismaCommand).not.toHaveBeenCalled()
        expect(records).toEqual([existingRecord])
        const progress = onProgress.mock.calls.at(-1)?.[0]
        expect(progress?.before).toEqual({
            applied: [previousMigration.name],
            pending: [unsafe.name],
        })
        expect(progress?.after).toBeUndefined()
        expect(
            formatMigrationReport({
                environment: config.environment,
                sourceCommitSha: config.sourceCommitSha,
                before: progress?.before,
                after: progress?.after,
                appliedMigrations: progress?.appliedMigrations,
                databaseIdentityVerified: progress?.databaseIdentityVerified ?? false,
                tlsVerified: progress?.tlsVerified ?? false,
                result: 'blocked',
                failureStage: 'migration safety analysis',
                failureCode: 'unsafe_pending_migration',
            }),
        ).toContain('Migration status after: not verified')
    })
})

describe('migration workflow configuration', () => {
    it('is dispatch-only, serialized per environment, and never cancels an in-progress run', () => {
        const workflow = readFileSync(
            resolve(process.cwd(), '.github/workflows/migrate-database.yml'),
            'utf8',
        )
        expect(workflow).toMatch(/workflow_dispatch:/)
        expect(workflow).not.toMatch(/^\s*(push|pull_request):/m)
        expect(workflow).toContain('group: database-migrations-${{ inputs.target_environment }}')
        expect(workflow).toContain('cancel-in-progress: false')
        expect(workflow).toContain('npm audit')
        expect(workflow.lastIndexOf('npm audit')).toBeLessThan(
            workflow.indexOf('MIGRATION_DATABASE_URL: ${{ secrets.MIGRATION_DATABASE_URL }}'),
        )
    })
})
