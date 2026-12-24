import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createPrismaClient } from '../db/create-prisma-client.js'
import { createMigrationDatabase } from '../migration-workflow/database.js'
import {
    analyzeMigrationHistory,
    checksumMigrationSql,
    type MigrationFile,
} from '../migration-workflow/migration-safety.js'
import { assertSafeIntegrationDatabase } from './database-safety.js'

const databaseUrl = process.env['DATABASE_URL']
assertSafeIntegrationDatabase({
    databaseUrl,
    integrationFlag: process.env['DWMC_INTEGRATION_TEST'],
    nodeEnv: process.env['NODE_ENV'],
})

const prisma = createPrismaClient(databaseUrl!)
const migrationDatabase = createMigrationDatabase(prisma)

describe('migration workflow database inspection', () => {
    beforeAll(async () => {
        await prisma.$connect()
    })

    afterAll(async () => {
        await migrationDatabase.disconnect()
    })

    it('reads only the guarded disposable local database identity', async () => {
        const identity = await migrationDatabase.readIdentity()
        expect(identity.databaseName).toBe('dwmc_api_test')
        expect(identity.schemaName).toBe('public')
        expect(typeof identity.roleName).toBe('string')
        expect(typeof identity.tlsEnabled).toBe('boolean')
    })

    it('reads applied migration identifiers and checksums without mutation', async () => {
        const history = await migrationDatabase.readMigrationHistory()
        expect(history.length).toBeGreaterThan(0)
        expect(history.every((migration) => /^[a-f0-9]{64}$/i.test(migration.checksum))).toBe(true)
        expect(history.every((migration) => typeof migration.migrationName === 'string')).toBe(true)

        const directories = await readdir(resolve('prisma/migrations'), { withFileTypes: true })
        const migrations = await Promise.all(
            directories
                .filter((entry) => entry.isDirectory())
                .map(async ({ name }): Promise<MigrationFile> => {
                    const sql = await readFile(
                        resolve('prisma/migrations', name, 'migration.sql'),
                        'utf8',
                    )
                    return { name, sql, checksum: checksumMigrationSql(sql) }
                }),
        )
        expect(analyzeMigrationHistory(migrations, history).pending).toEqual([])
    })
})
