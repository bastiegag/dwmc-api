import { describe, expect, it } from 'vitest'

import { verifyCiRun } from './verify-ci-run.mjs'

const sha = 'a'.repeat(40)
const successfulRun = {
    id: 1,
    name: 'CI',
    event: 'push',
    head_branch: 'staging',
    head_sha: sha,
    conclusion: 'success',
}
const successfulJobs = [
    { name: 'Lint, typecheck, test and build', conclusion: 'success' },
    { name: 'PostgreSQL integration tests', conclusion: 'success' },
    { name: 'Native production build', conclusion: 'success' },
]

const fetchFor =
    (run, jobs = successfulJobs, refSha = sha) =>
    async (url) => {
        const body = url.endsWith('/jobs?per_page=100')
            ? { jobs }
            : url.includes('/git/ref/heads/')
              ? { object: { sha: refSha } }
              : run
        return new Response(JSON.stringify(body), { status: 200 })
    }

describe('CI deployment eligibility', () => {
    it('accepts only a successful push run with every required job', async () => {
        await expect(
            verifyCiRun({
                repository: 'bastiegag/dwmc-api',
                token: 'synthetic-token',
                commitSha: sha,
                environment: 'staging',
                runId: '1',
                fetchImpl: fetchFor(successfulRun),
            }),
        ).resolves.toMatchObject({ commitSha: sha, branch: 'staging' })
    })

    it('rejects pull requests, stale revisions, failed jobs, and production from staging', async () => {
        await expect(
            verifyCiRun({
                repository: 'bastiegag/dwmc-api',
                token: 'synthetic-token',
                commitSha: sha,
                environment: 'staging',
                runId: '1',
                fetchImpl: fetchFor({ ...successfulRun, event: 'pull_request' }),
            }),
        ).rejects.toThrow('successful push CI run')
        await expect(
            verifyCiRun({
                repository: 'bastiegag/dwmc-api',
                token: 'synthetic-token',
                commitSha: sha,
                environment: 'staging',
                runId: '1',
                fetchImpl: fetchFor(successfulRun, successfulJobs, 'c'.repeat(40)),
            }),
        ).rejects.toThrow('stale')
        await expect(
            verifyCiRun({
                repository: 'bastiegag/dwmc-api',
                token: 'synthetic-token',
                commitSha: sha,
                environment: 'staging',
                runId: '1',
                fetchImpl: fetchFor(
                    successfulRun,
                    successfulJobs.map((job) =>
                        job.name === 'Native production build'
                            ? { ...job, conclusion: 'failure' }
                            : job,
                    ),
                ),
            }),
        ).rejects.toThrow('Native production build')
        await expect(
            verifyCiRun({
                repository: 'bastiegag/dwmc-api',
                token: 'synthetic-token',
                commitSha: sha,
                environment: 'production',
                runId: '1',
                fetchImpl: fetchFor(successfulRun),
            }),
        ).rejects.toThrow('successful push CI run')
    })
})
