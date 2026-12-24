import type { PrismaClient } from '../generated/prisma/client.js'
import type { DatabaseIdentity, MigrationRecord } from './migration-safety.js'

export type MigrationDatabase = {
    readIdentity: () => Promise<DatabaseIdentity>
    readMigrationHistory: () => Promise<MigrationRecord[]>
    disconnect: () => Promise<void>
}

export const createMigrationDatabase = (prisma: PrismaClient): MigrationDatabase => ({
    async readIdentity() {
        try {
            const rows = await prisma.$queryRaw<DatabaseIdentity[]>`
                SELECT
                    current_database() AS "databaseName",
                    current_schema() AS "schemaName",
                    current_user AS "roleName",
                    (
                        SELECT ssl
                        FROM pg_stat_ssl
                        WHERE pid = pg_backend_pid()
                    ) AS "tlsEnabled"
            `
            if (rows.length !== 1) throw new Error('Unexpected identity result')
            return rows[0]!
        } catch {
            throw new Error('Database identity or TLS verification failed.')
        }
    },
    async readMigrationHistory() {
        try {
            return await prisma.$queryRaw<MigrationRecord[]>`
                SELECT
                    migration_name AS "migrationName",
                    checksum,
                    finished_at AS "finishedAt",
                    rolled_back_at AS "rolledBackAt",
                    started_at AS "startedAt"
                FROM "_prisma_migrations"
                ORDER BY migration_name
            `
        } catch {
            throw new Error(
                'Prisma migration history is missing or unreadable; a separately reviewed baseline is required.',
            )
        }
    },
    async disconnect() {
        try {
            await prisma.$disconnect()
        } catch {
            throw new Error('Database connection cleanup failed.')
        }
    },
})
