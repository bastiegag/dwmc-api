import { randomUUID } from 'node:crypto'
import { cp, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { PrismaClient } from '@prisma/client'
import { beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '../db/prisma.js'
import { assertSafeIntegrationDatabase } from './database-safety.js'

const balanceMigration = '20261208034100_store_current_account_balance'

const runMigrations = (schemaPath: string, databaseUrl: string) => {
    const command = process.platform === 'win32' ? 'npx.cmd' : 'npx'
    const result = spawnSync(command, ['prisma', 'migrate', 'deploy', '--schema', schemaPath], {
        cwd: process.cwd(),
        env: {
            ...process.env,
            DATABASE_URL: databaseUrl,
            DWMC_INTEGRATION_TEST: '1',
            NODE_ENV: 'test',
        },
        encoding: 'utf8',
        maxBuffer: 2 * 1024 * 1024,
    })

    if (result.status !== 0) {
        throw new Error(`Prisma migration deployment failed:\n${result.stdout}\n${result.stderr}`)
    }
}

describe('account balance migration', () => {
    beforeAll(async () => {
        assertSafeIntegrationDatabase({
            databaseUrl: process.env['DATABASE_URL'],
            integrationFlag: process.env['DWMC_INTEGRATION_TEST'],
            nodeEnv: process.env['NODE_ENV'],
        })
    })

    it('preserves active balances and account data before removing legacy balance fields', async () => {
        const baseUrl = assertSafeIntegrationDatabase({
            databaseUrl: process.env['DATABASE_URL'],
            integrationFlag: process.env['DWMC_INTEGRATION_TEST'],
            nodeEnv: process.env['NODE_ENV'],
        })
        const schemaName = `account_balance_migration_${randomUUID().replaceAll('-', '')}`
        const isolatedUrl = new URL(baseUrl)
        isolatedUrl.searchParams.set('schema', schemaName)
        const tempDirectory = await mkdtemp(join(tmpdir(), 'dwmc-account-balance-migration-'))
        const prismaDirectory = join(tempDirectory, 'prisma')
        const migrationsDirectory = join(prismaDirectory, 'migrations')
        const schemaPath = join(prismaDirectory, 'schema.prisma')
        let migrationClient: PrismaClient | undefined

        try {
            await prisma.$executeRawUnsafe(`CREATE SCHEMA "${schemaName}"`)
            await mkdir(migrationsDirectory, { recursive: true })
            await cp(join(process.cwd(), 'prisma/schema.prisma'), schemaPath)
            await cp(
                join(process.cwd(), 'prisma/migrations/migration_lock.toml'),
                join(migrationsDirectory, 'migration_lock.toml'),
            )

            const migrationEntries = await readdir(join(process.cwd(), 'prisma/migrations'), {
                withFileTypes: true,
            })
            const migrationNames = migrationEntries
                .filter((entry) => entry.isDirectory() && entry.name < balanceMigration)
                .map((entry) => entry.name)
                .sort()
            expect(migrationNames).toContain('20261206110000_add_account_balance_adjustments')

            for (const migrationName of migrationNames) {
                await cp(
                    join(process.cwd(), 'prisma/migrations', migrationName),
                    join(migrationsDirectory, migrationName),
                    { recursive: true },
                )
            }

            runMigrations(schemaPath, isolatedUrl.toString())
            migrationClient = new PrismaClient({
                datasources: { db: { url: isolatedUrl.toString() } },
            })

            await migrationClient.$executeRaw`
                INSERT INTO "UserProfile" ("id", "authUserId", "updatedAt")
                VALUES ('migration-user', 'migration-auth-user', CURRENT_TIMESTAMP)
            `
            await migrationClient.$executeRaw`
                INSERT INTO "Account" (
                    "id", "userProfileId", "name", "type", "startingBalance",
                    "goal", "color", "icon", "isArchived", "updatedAt"
                )
                VALUES
                    ('migration-checking', 'migration-user', 'Checking', 'CHECKING', 100.10, NULL, 'primary', 'wallet', false, CURRENT_TIMESTAMP),
                    ('migration-archived', 'migration-user', 'Archived', 'SAVINGS', -20.00, 500.00, 'success', 'piggy-bank', true, CURRENT_TIMESTAMP),
                    ('migration-zero', 'migration-user', 'Zero', 'CASH', 0.00, NULL, 'primary', 'wallet', false, CURRENT_TIMESTAMP)
            `
            await migrationClient.$executeRaw`
                INSERT INTO "Transaction" (
                    "id", "userProfileId", "accountId", "fromAccountId", "toAccountId",
                    "type", "amount", "date", "isArchived", "updatedAt"
                )
                VALUES
                    ('migration-income', 'migration-user', 'migration-checking', NULL, NULL, 'INCOME', 10.25, '2026-11-01', false, CURRENT_TIMESTAMP),
                    ('migration-expense', 'migration-user', 'migration-checking', NULL, NULL, 'EXPENSE', 3.50, '2026-11-02', false, CURRENT_TIMESTAMP),
                    ('migration-transfer', 'migration-user', NULL, 'migration-checking', 'migration-archived', 'TRANSFER', 4.25, '2026-11-03', false, CURRENT_TIMESTAMP),
                    ('migration-archived-income', 'migration-user', 'migration-checking', NULL, NULL, 'INCOME', 99.00, '2026-11-04', true, CURRENT_TIMESTAMP)
            `
            await migrationClient.$executeRaw`
                INSERT INTO "AccountBalanceAdjustment" (
                    "id", "accountId", "amount", "previousBalance", "resultingBalance"
                )
                VALUES
                    ('migration-adjustment-checking', 'migration-checking', 2.00, 0, 0),
                    ('migration-adjustment-archived', 'migration-archived', -1.00, 0, 0)
            `

            const finalMigrationPath = join(process.cwd(), 'prisma/migrations', balanceMigration)
            await cp(finalMigrationPath, join(migrationsDirectory, balanceMigration), {
                recursive: true,
            })
            runMigrations(schemaPath, isolatedUrl.toString())

            const migratedAccounts = await migrationClient.account.findMany({
                orderBy: { id: 'asc' },
            })
            expect(
                migratedAccounts.map((account) => ({
                    id: account.id,
                    currentBalance: account.currentBalance.toString(),
                    goal: account.goal?.toString() ?? null,
                    isArchived: account.isArchived,
                })),
            ).toEqual([
                {
                    id: 'migration-archived',
                    currentBalance: '-16.75',
                    goal: '500',
                    isArchived: true,
                },
                {
                    id: 'migration-checking',
                    currentBalance: '104.6',
                    goal: null,
                    isArchived: false,
                },
                {
                    id: 'migration-zero',
                    currentBalance: '0',
                    goal: null,
                    isArchived: false,
                },
            ])

            const transactionIds = await migrationClient.transaction.findMany({
                select: { id: true },
                orderBy: { id: 'asc' },
            })
            expect(transactionIds.map(({ id }) => id)).toEqual([
                'migration-archived-income',
                'migration-expense',
                'migration-income',
                'migration-transfer',
            ])

            const currentBalanceColumn = await migrationClient.$queryRaw<
                Array<{ exists: boolean }>
            >`
                SELECT EXISTS (
                    SELECT 1
                    FROM information_schema.columns
                    WHERE table_schema = ${schemaName}
                      AND table_name = 'Account'
                      AND column_name = 'currentBalance'
                ) AS exists
            `
            const oldBalanceColumn = await migrationClient.$queryRaw<Array<{ exists: boolean }>>`
                SELECT EXISTS (
                    SELECT 1
                    FROM information_schema.columns
                    WHERE table_schema = ${schemaName}
                      AND table_name = 'Account'
                      AND column_name = 'startingBalance'
                ) AS exists
            `
            expect(currentBalanceColumn[0]?.exists).toBe(true)
            expect(oldBalanceColumn[0]?.exists).toBe(false)

            const oldAccountTypeColumn = await migrationClient.$queryRaw<
                Array<{ exists: boolean }>
            >`
                SELECT EXISTS (
                    SELECT 1
                    FROM information_schema.columns
                    WHERE table_schema = ${schemaName}
                      AND table_name = 'Account'
                      AND column_name = 'type'
                ) AS exists
            `
            const adjustmentTable = await migrationClient.$queryRaw<Array<{ exists: boolean }>>`
                SELECT EXISTS (
                    SELECT 1
                    FROM information_schema.tables
                    WHERE table_schema = ${schemaName}
                      AND table_name = 'AccountBalanceAdjustment'
                ) AS exists
            `
            expect(oldAccountTypeColumn[0]?.exists).toBe(false)
            expect(adjustmentTable[0]?.exists).toBe(false)
        } finally {
            await migrationClient?.$disconnect()
            await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
            await rm(tempDirectory, { recursive: true, force: true })
        }
    })
})
