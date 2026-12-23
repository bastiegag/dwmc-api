#!/usr/bin/env node

import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const buildDatabaseUrl =
    process.env['DATABASE_URL'] ?? 'postgresql://127.0.0.1:5432/dwmc_build?schema=public'

const run = (args, environment = process.env) => {
    const result = spawnSync(npm, args, {
        env: environment,
        stdio: 'inherit',
    })

    if (result.error) {
        throw result.error
    }
    if (result.status !== 0) {
        process.exit(result.status ?? 1)
    }
}

run(['ci', '--ignore-scripts'])
run(['run', 'build'], {
    ...process.env,
    DATABASE_URL: buildDatabaseUrl,
})
run(['ci', '--omit=dev', '--omit=optional', '--ignore-scripts'])
run(['ls', '--omit=dev', '--omit=optional', '--depth=0'])
run(['audit', '--omit=dev', '--omit=optional'])

if (!existsSync('dist/server.js')) {
    throw new Error('Native production build did not produce dist/server.js')
}

const require = createRequire(import.meta.url)
for (const name of ['effect', 'mysql2', 'prisma', '@prisma/config']) {
    try {
        require.resolve(name)
    } catch (error) {
        if (error.code === 'MODULE_NOT_FOUND') {
            continue
        }
        throw error
    }
    throw new Error(`${name} must not be installed in native production dependencies`)
}

console.log('Native Render build completed with production-only dependencies.')
