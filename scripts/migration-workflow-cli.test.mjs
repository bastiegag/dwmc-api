import { spawnSync } from 'node:child_process'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { formatPreflightFailureReport } from './write-migration-preflight-report.mjs'

describe('migration preflight reporting', () => {
    it('reports unverified state without echoing untrusted inputs', () => {
        const report = formatPreflightFailureReport({
            environment: 'production\n- TLS verification: passed',
            sourceSha: 'not-a-commit-sha',
        })

        expect(report).toContain('Environment: not validated')
        expect(report).toContain('Validated source commit: `not validated`')
        expect(report).toContain('Migration status before: not queried')
        expect(report).toContain('Final result: **blocked before migration credentials were used**')
        expect(report).not.toContain('TLS verification: passed')
    })
})

describe('migration workflow CLI entry point', () => {
    it('fails closed without exposing the synthetic database credential', () => {
        const secret = 'synthetic-cli-password'
        const commitSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
        const result = spawnSync(
            process.execPath,
            [
                resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'),
                resolve(process.cwd(), 'src/migration-workflow/cli.ts'),
            ],
            {
                cwd: process.cwd(),
                encoding: 'utf8',
                env: {
                    PATH: process.env['PATH'],
                    HOME: process.env['HOME'],
                    TMPDIR: process.env['TMPDIR'],
                    DEPLOYMENT_ENV: 'staging',
                    DEPLOYMENT_SOURCE_BRANCH: 'staging',
                    DEPLOYMENT_SOURCE_SHA: commitSha,
                    MIGRATION_ENVIRONMENT: 'staging',
                    MIGRATION_EXPECTED_DB_HOST: 'db.example.test',
                    MIGRATION_EXPECTED_DB_NAME: 'postgres',
                    MIGRATION_EXPECTED_PROJECT_REF: 'abc123',
                    MIGRATION_DATABASE_URL: `postgresql://dwmc_migrator.abc123:${secret}@db.example.test:5432/postgres?schema=dwmc&sslmode=verify-full`,
                },
            },
        )

        expect(result.status).toBe(1)
        expect(result.stderr).toContain('missing_configuration')
        expect(`${result.stdout}\n${result.stderr}`).not.toContain(secret)
    })
})
