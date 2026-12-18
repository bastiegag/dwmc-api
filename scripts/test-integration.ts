import { spawnSync } from 'node:child_process'
import {
    assertSafeIntegrationDatabase,
    TEST_DATABASE_NAME,
} from '../src/integration-tests/database-safety.js'

const databaseUrl = process.env['DATABASE_URL']
const integrationFlag = process.env['DWMC_INTEGRATION_TEST']
const nodeEnv = process.env['NODE_ENV']

const testDatabase = assertSafeIntegrationDatabase({
    databaseUrl,
    integrationFlag,
    nodeEnv,
})

const environment = {
    ...process.env,
    DATABASE_URL: testDatabase.toString(),
    DWMC_INTEGRATION_TEST: integrationFlag,
    NODE_ENV: nodeEnv,
}
const command = process.platform === 'win32' ? 'npx.cmd' : 'npx'
const generate = spawnSync(command, ['prisma', 'generate'], {
    env: environment,
    stdio: 'inherit',
})
if (generate.status !== 0) process.exit(generate.status ?? 1)

const adminDatabaseUrl = new URL(testDatabase)
adminDatabaseUrl.pathname = '/postgres'

const { createPrismaClient } = await import('../src/db/create-prisma-client.js')
const adminPrisma = createPrismaClient(adminDatabaseUrl.toString())

try {
    const result = await adminPrisma.$queryRaw<Array<{ exists: boolean }>>`
        SELECT EXISTS (
            SELECT 1 FROM pg_database WHERE datname = ${TEST_DATABASE_NAME}
        ) AS exists
    `

    if (!result[0]?.exists) {
        await adminPrisma.$executeRawUnsafe(`CREATE DATABASE "${TEST_DATABASE_NAME}"`)
    }
} catch {
    throw new Error(
        `Could not verify or create ${TEST_DATABASE_NAME}. ` +
            'Ensure PostgreSQL is reachable and the configured role has CREATEDB permission.',
    )
} finally {
    await adminPrisma.$disconnect()
}

for (const args of [
    ['prisma', 'migrate', 'deploy'],
    ['vitest', 'run', '--config', 'vitest.integration.config.ts'],
]) {
    const result = spawnSync(command, args, {
        env: environment,
        stdio: 'inherit',
    })
    if (result.status !== 0) process.exit(result.status ?? 1)
}
