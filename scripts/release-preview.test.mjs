import { describe, expect, it } from 'vitest'

import {
    buildReleaseRange,
    compareSemVer,
    createReleasePreview,
    formatReleasePreview,
    validateReleaseRequest,
} from './release-preview.mjs'

const sourceSha = 'a'.repeat(40)
const priorSha = 'b'.repeat(40)
const rootSha = 'c'.repeat(40)
const stagingSha = 'd'.repeat(40)
const otherSha = 'e'.repeat(40)
const requiredMainJobs = [
    { name: 'Lint, typecheck, test and build', conclusion: 'success' },
    { name: 'PostgreSQL integration tests', conclusion: 'success' },
    { name: 'Native production build', conclusion: 'success' },
]
const requiredMigrationJobs = [
    { name: 'Validate selected revision and migration tooling', conclusion: 'success' },
    { name: 'Apply and verify database migrations', conclusion: 'success' },
]

const successfulMainRun = {
    id: 321,
    name: 'CI',
    event: 'push',
    head_branch: 'main',
    head_sha: sourceSha,
    conclusion: 'success',
}

const taggedGit = (args) => {
    if (args[0] === 'rev-list' && args[1] === '--first-parent') {
        return `${sourceSha}\n${priorSha}\n${rootSha}`
    }
    if (args[0] === 'for-each-ref') return `v0.1.0\0${priorSha}\0`
    if (args[0] === 'log') {
        expect(args.at(-1)).toBe(`${priorSha}..${sourceSha}`)
        return `${otherSha}\tAdd a reviewed feature`
    }
    if (args[0] === 'merge-base' && args[2] === stagingSha) return ''
    throw new Error(`Unexpected synthetic git command: ${args.join(' ')}`)
}

const firstReleaseGit = (args) => {
    if (args[0] === 'rev-list' && args[1] === '--first-parent') {
        return `${sourceSha}\n${rootSha}`
    }
    if (args[0] === 'for-each-ref') return ''
    if (args[0] === 'rev-list' && args[1] === '--max-parents=0') return rootSha
    if (args[0] === 'log') {
        expect(args.at(-1)).toBe(sourceSha)
        return `${rootSha}\tInitial synthetic commit\n${sourceSha}\tFirst feature`
    }
    throw new Error(`Unexpected synthetic git command: ${args.join(' ')}`)
}

const jsonResponse = (body, status = 200) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    })

const createFetch = ({
    packageVersion = '1.0.0-beta.1',
    candidateTagName = 'v1.0.0-beta.1',
    mainRun = successfulMainRun,
    mainJobs = requiredMainJobs,
    mainTip = sourceSha,
    issues = { 1: 'open', 2: 'open', 23: 'open' },
    candidateTagExists = false,
    migrationRun,
    migrationJobs = requiredMigrationJobs,
    previousTagSha = priorSha,
} = {}) => {
    const calls = []
    const fetchImpl = async (url, options = {}) => {
        calls.push({ url, options })
        expect(options.method).toBe('GET')
        expect(options.redirect).toBe('error')
        expect(options.headers.Authorization).toBe('Bearer synthetic-token')
        const parsed = new URL(url)
        const path = parsed.pathname

        if (path.endsWith('/actions/runs') && parsed.searchParams.has('event')) {
            return jsonResponse({ workflow_runs: mainRun ? [mainRun] : [] })
        }
        if (path.endsWith('/git/ref/heads/main')) {
            return jsonResponse({ object: { sha: mainTip } })
        }
        if (path.endsWith(`/actions/runs/${successfulMainRun.id}/jobs`)) {
            return jsonResponse({ jobs: mainJobs })
        }
        if (path.endsWith(`/contents/package.json`)) {
            const content = Buffer.from(JSON.stringify({ version: packageVersion })).toString(
                'base64',
            )
            return jsonResponse({ encoding: 'base64', content })
        }
        if (path.endsWith(`/git/ref/tags/${candidateTagName}`)) {
            return candidateTagExists
                ? jsonResponse({ object: { type: 'commit', sha: sourceSha } })
                : jsonResponse({}, 404)
        }
        if (path.endsWith('/git/ref/tags/v0.1.0')) {
            return jsonResponse({
                object: { type: 'commit', sha: previousTagSha },
            })
        }
        if (path.endsWith('/actions/runs/51658616162')) {
            return jsonResponse(
                migrationRun ?? {
                    id: 51658616162,
                    name: 'Database migrations',
                    path: '.github/workflows/migrate-database.yml',
                    event: 'workflow_dispatch',
                    head_branch: 'staging',
                    head_sha: stagingSha,
                    display_title: 'Database migrations',
                    conclusion: 'failure',
                },
            )
        }
        if (path.endsWith('/actions/runs/51658616162/jobs')) {
            return jsonResponse({ jobs: migrationJobs })
        }
        const issueMatch = /\/issues\/(1|2|23)$/.exec(path)
        if (issueMatch) return jsonResponse({ state: issues[Number(issueMatch[1])] })
        throw new Error(`Unexpected synthetic GitHub GET: ${url}`)
    }
    return { fetchImpl, calls }
}

const createPreview = (overrides = {}) => {
    const { fetchImpl, calls } = createFetch(overrides.fetch)
    return {
        calls,
        promise: createReleasePreview({
            eventName: 'workflow_dispatch',
            workflowRef: 'staging',
            version: '1.0.0-beta.1',
            sourceSha,
            repository: 'bastiegag/dwmc-api',
            token: 'synthetic-token',
            fetchImpl,
            runGitImpl: overrides.runGitImpl ?? taggedGit,
            ...overrides.request,
        }),
    }
}

describe('backend release preview', () => {
    it('generates a read-only preview and keeps validation separate from eligibility', async () => {
        const { promise, calls } = createPreview()
        const preview = await promise
        const summary = formatReleasePreview(preview)

        expect(preview).toMatchObject({
            previewGenerated: true,
            releaseEligible: false,
            tag: 'v1.0.0-beta.1',
            sourceSha,
            packageVersion: '1.0.0-beta.1',
            ci: { runId: successfulMainRun.id, branch: 'main' },
            range: { baseTag: 'v0.1.0', baseSha: priorSha, headSha: sourceSha },
        })
        expect(preview.blockers).toContain('Issue #1 remains open.')
        expect(preview.blockers).toContain('Issue #23 remains open.')
        expect(preview.blockers).toContain(
            'Staging application acceptance and deployed smoke-test evidence are not verified by this preview; a successful main CI run or migration run is not a substitute.',
        )
        expect(summary).toContain('Preview only')
        expect(summary).toContain('Final eligibility: **BLOCKED**')
        expect(summary).toContain('Staging migration evidence: not verified')
        expect(summary).toContain('Issue #1: open.')
        expect(calls.length).toBeGreaterThan(0)
        expect(calls.every(({ options }) => options.method === 'GET')).toBe(true)
    })

    it('handles a first release from the real initial commit without inventing a prior tag', () => {
        const range = buildReleaseRange({
            sourceSha,
            version: '0.1.0',
            runGitImpl: firstReleaseGit,
        })

        expect(range).toMatchObject({
            baseTag: null,
            baseSha: rootSha,
            headSha: sourceSha,
            firstRelease: true,
        })
        expect(range.commits.map(({ sha }) => sha)).toEqual([rootSha, sourceSha])
    })

    it('generates a first-release preview without looking up an invented prior tag', async () => {
        const { fetchImpl, calls } = createFetch({
            packageVersion: '0.1.0',
            candidateTagName: 'v0.1.0',
        })
        const preview = await createReleasePreview({
            eventName: 'workflow_dispatch',
            workflowRef: 'staging',
            version: '0.1.0',
            sourceSha,
            repository: 'bastiegag/dwmc-api',
            token: 'synthetic-token',
            fetchImpl,
            runGitImpl: firstReleaseGit,
        })

        expect(preview.range).toMatchObject({
            baseTag: null,
            baseSha: rootSha,
            firstRelease: true,
        })
        expect(calls.filter(({ url }) => url.endsWith('/git/ref/tags/v0.1.0')).length).toBe(1)
    })

    it('compares prerelease identifiers according to SemVer precedence', () => {
        expect(compareSemVer('1.0.0-beta.1', '1.0.0-beta.2')).toBe(-1)
        expect(compareSemVer('1.0.0-beta.2', '1.0.0-beta')).toBe(1)
        expect(compareSemVer('1.0.0-beta', '1.0.0')).toBe(-1)
        expect(compareSemVer('1.0.0+build.1', '1.0.0+build.2')).toBe(0)
        expect(compareSemVer(`1.${'9'.repeat(40)}.0`, `1.${'1'.repeat(41)}.0`)).toBe(-1)
    })

    it('rejects invalid SemVer, wrong event or branch, and non-full source SHAs', () => {
        const base = {
            eventName: 'workflow_dispatch',
            workflowRef: 'staging',
            version: '1.0.0-beta.1',
            sourceSha,
        }
        expect(() => validateReleaseRequest({ ...base, version: 'v1.0.0' })).toThrow('SemVer')
        expect(() => validateReleaseRequest({ ...base, eventName: 'pull_request' })).toThrow(
            'manual workflow dispatch',
        )
        expect(() => validateReleaseRequest({ ...base, workflowRef: 'main' })).toThrow(
            'staging branch',
        )
        expect(() => validateReleaseRequest({ ...base, sourceSha: 'abc123' })).toThrow(
            'full 40-character',
        )
    })

    it('rejects an already existing v-prefixed tag', async () => {
        const { promise } = createPreview({
            fetch: { candidateTagExists: true },
        })
        await expect(promise).rejects.toThrow('Release tag v1.0.0-beta.1 already exists')
    })

    it('rejects a requested version that differs from package.json at the selected SHA', async () => {
        const { promise } = createPreview({
            fetch: { packageVersion: '0.1.0' },
        })
        await expect(promise).rejects.toThrow('Release version mismatch')
    })

    it('rejects stale main revisions, unsuccessful CI runs, and missing required jobs', async () => {
        const stale = createPreview({
            fetch: { mainTip: otherSha },
        })
        await expect(stale.promise).rejects.toThrow('stale')

        const failedRun = createPreview({
            fetch: { mainRun: { ...successfulMainRun, conclusion: 'failure' } },
        })
        await expect(failedRun.promise).rejects.toThrow('successful push CI run')

        const missingJob = createPreview({
            fetch: {
                mainJobs: requiredMainJobs.filter(({ name }) => name !== 'Native production build'),
            },
        })
        await expect(missingJob.promise).rejects.toThrow('Native production build')
    })

    it('does not treat a missing or audit-blocked staging migration run as evidence', async () => {
        const missing = createPreview()
        const missingPreview = await missing.promise
        expect(missingPreview.migrationEvidence).toMatchObject({
            verified: false,
            reason: 'No staging migration run was selected.',
        })

        const negativeRun = createPreview({
            request: { stagingMigrationRunId: '51658616162' },
        })
        const negativePreview = await negativeRun.promise
        expect(negativePreview.migrationEvidence).toMatchObject({
            verified: false,
            reason: 'The selected run is not a successful manual staging migration.',
        })
        expect(negativePreview.releaseEligible).toBe(false)
    })

    it('requires a successful verified staging migration run and still blocks open prerequisites', async () => {
        const successfulMigrationRun = {
            id: 51658616162,
            name: 'Database migrations',
            path: '.github/workflows/migrate-database.yml',
            event: 'workflow_dispatch',
            head_branch: 'staging',
            head_sha: stagingSha,
            display_title: `Migrate staging at ${stagingSha}`,
            conclusion: 'success',
        }
        const { promise } = createPreview({
            request: { stagingMigrationRunId: '51658616162' },
            fetch: { migrationRun: successfulMigrationRun },
        })
        const preview = await promise

        expect(preview.migrationEvidence).toMatchObject({
            verified: true,
            sourceSha: stagingSha,
        })
        expect(preview.releaseEligible).toBe(false)
        expect(preview.blockers).toContain('Issue #1 remains open.')
        expect(preview.blockers).toContain('Issue #23 remains open.')
    })

    it('blocks eligibility when the migration run does not cover the selected release source', async () => {
        const unrelatedStagingRun = {
            id: 51658616162,
            name: 'Database migrations',
            path: '.github/workflows/migrate-database.yml',
            event: 'workflow_dispatch',
            head_branch: 'staging',
            head_sha: stagingSha,
            display_title: `Migrate staging at ${stagingSha}`,
            conclusion: 'success',
        }
        const { promise } = createPreview({
            request: { stagingMigrationRunId: '51658616162' },
            fetch: { migrationRun: unrelatedStagingRun },
            runGitImpl: (args) => {
                if (args[0] === 'merge-base') {
                    const error = new Error('not an ancestor')
                    error.status = 1
                    throw error
                }
                return taggedGit(args)
            },
        })
        const preview = await promise

        expect(preview.migrationEvidence).toMatchObject({
            verified: false,
            reason: 'The staging migration source is not contained in the selected main revision.',
        })
    })

    it('does not accept a successful migration run with a missing required job', async () => {
        const successfulMigrationRun = {
            id: 51658616162,
            name: 'Database migrations',
            path: '.github/workflows/migrate-database.yml',
            event: 'workflow_dispatch',
            head_branch: 'staging',
            head_sha: stagingSha,
            display_title: `Migrate staging at ${stagingSha}`,
            conclusion: 'success',
        }
        const { promise } = createPreview({
            request: { stagingMigrationRunId: '51658616162' },
            fetch: {
                migrationRun: successfulMigrationRun,
                migrationJobs: requiredMigrationJobs.filter(
                    ({ name }) => name !== 'Apply and verify database migrations',
                ),
            },
        })
        const preview = await promise

        expect(preview.migrationEvidence).toMatchObject({
            verified: false,
            reason: 'The staging migration run did not pass: Apply and verify database migrations.',
        })
    })

    it('rejects a missing successful main CI run', async () => {
        const { promise } = createPreview({
            fetch: { mainRun: null },
        })
        await expect(promise).rejects.toThrow('No completed CI run found')
    })
})
