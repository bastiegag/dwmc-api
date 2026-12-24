#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

import { verifyCiRun } from './verify-ci-run.mjs'

const GITHUB_API = 'https://api.github.com'
const REQUEST_TIMEOUT_MS = 10_000
const REQUIRED_MIGRATION_JOBS = [
    'Validate selected revision and migration tooling',
    'Apply and verify database migrations',
]
const REQUIRED_MAIN_JOBS = [
    'Lint, typecheck, test and build',
    'PostgreSQL integration tests',
    'Native production build',
]
const SHA_PATTERN = /^[0-9a-f]{40}$/i
const SEMVER_PATTERN =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/

class GitHubApiError extends Error {
    constructor(status) {
        super(`GitHub API request failed (HTTP ${status})`)
        this.status = status
    }
}

const parseSemVer = (version) => {
    if (typeof version !== 'string') return null
    const match = SEMVER_PATTERN.exec(version)
    if (!match) return null
    return {
        major: match[1],
        minor: match[2],
        patch: match[3],
        prerelease: match[4]?.split('.') ?? [],
    }
}

export const compareSemVer = (left, right) => {
    const a = parseSemVer(left)
    const b = parseSemVer(right)
    if (!a || !b) throw new Error('Cannot compare an invalid SemVer version')

    for (const part of ['major', 'minor', 'patch']) {
        if (a[part] !== b[part]) {
            if (a[part].length !== b[part].length) {
                return a[part].length < b[part].length ? -1 : 1
            }
            return a[part] < b[part] ? -1 : 1
        }
    }
    if (a.prerelease.length === 0 && b.prerelease.length > 0) return 1
    if (a.prerelease.length > 0 && b.prerelease.length === 0) return -1
    for (let index = 0; index < Math.max(a.prerelease.length, b.prerelease.length); index += 1) {
        const leftIdentifier = a.prerelease[index]
        const rightIdentifier = b.prerelease[index]
        if (leftIdentifier === undefined) return -1
        if (rightIdentifier === undefined) return 1
        if (leftIdentifier === rightIdentifier) continue
        const leftNumeric = /^\d+$/.test(leftIdentifier)
        const rightNumeric = /^\d+$/.test(rightIdentifier)
        if (leftNumeric && rightNumeric) {
            if (leftIdentifier.length !== rightIdentifier.length) {
                return leftIdentifier.length < rightIdentifier.length ? -1 : 1
            }
            return leftIdentifier < rightIdentifier ? -1 : 1
        }
        if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1
        return leftIdentifier < rightIdentifier ? -1 : 1
    }
    return 0
}

export const validateReleaseRequest = ({
    eventName,
    workflowRef,
    version,
    sourceSha,
    stagingMigrationRunId,
}) => {
    if (eventName !== 'workflow_dispatch') {
        throw new Error('Release preview is permitted only for a manual workflow dispatch')
    }
    if (workflowRef !== 'staging') {
        throw new Error('Release preview tooling must run from the staging branch')
    }
    if (!parseSemVer(version)) {
        throw new Error('VERSION must be a valid SemVer version without a v prefix')
    }
    if (!SHA_PATTERN.test(sourceSha ?? '')) {
        throw new Error('SOURCE_SHA must be a full 40-character commit SHA')
    }
    if (stagingMigrationRunId && !/^[1-9]\d*$/.test(stagingMigrationRunId)) {
        throw new Error('STAGING_MIGRATION_RUN_ID must be a positive run ID')
    }
    return { version, sourceSha: sourceSha.toLowerCase() }
}

const runGit = (args) => {
    try {
        return execFileSync('git', args, {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
            maxBuffer: 8 * 1024 * 1024,
        }).trimEnd()
    } catch (error) {
        const gitError = new Error(
            'The selected Git revision or release range could not be verified',
        )
        gitError.status = error?.status
        throw gitError
    }
}

const parseTagRefs = (output) =>
    output
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
            const [name, objectSha, peeledSha] = line.split('\0')
            const version = name?.startsWith('v') ? name.slice(1) : ''
            if (!parseSemVer(version)) return null
            const commitSha = peeledSha || objectSha
            if (!SHA_PATTERN.test(commitSha ?? '')) return null
            return { name, version, commitSha: commitSha.toLowerCase() }
        })
        .filter(Boolean)

const parseCommitLog = (output) =>
    output
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
            const separator = line.indexOf('\t')
            if (separator < 0) throw new Error('The selected Git release range is malformed')
            return {
                sha: line.slice(0, separator),
                subject: line.slice(separator + 1),
            }
        })

export const buildReleaseRange = ({ sourceSha, version, runGitImpl = runGit }) => {
    const normalizedSha = sourceSha.toLowerCase()
    const firstParent = runGitImpl(['rev-list', '--first-parent', normalizedSha])
        .split(/\r?\n/)
        .filter(Boolean)
        .map((sha) => sha.toLowerCase())
    if (firstParent[0] !== normalizedSha) {
        throw new Error('The selected source commit is not available in the verified Git history')
    }

    const tags = parseTagRefs(
        runGitImpl([
            'for-each-ref',
            '--format=%(refname:short)%00%(objectname)%00%(*objectname)',
            'refs/tags/v*',
        ]),
    )
    const tagsByCommit = new Map()
    for (const tag of tags) {
        const atCommit = tagsByCommit.get(tag.commitSha) ?? []
        atCommit.push(tag)
        tagsByCommit.set(tag.commitSha, atCommit)
    }

    let previousTag
    for (const commitSha of firstParent) {
        const tagsAtCommit = tagsByCommit.get(commitSha)
        if (!tagsAtCommit?.length) continue
        tagsAtCommit.sort((left, right) => compareSemVer(right.version, left.version))
        previousTag = tagsAtCommit[0]
        break
    }

    if (previousTag && compareSemVer(version, previousTag.version) <= 0) {
        throw new Error(
            `VERSION must be greater than the latest prior release tag ${previousTag.name}`,
        )
    }

    if (previousTag) {
        const commits = parseCommitLog(
            runGitImpl([
                'log',
                '--no-merges',
                '--reverse',
                '--format=%H%x09%s',
                `${previousTag.commitSha}..${normalizedSha}`,
            ]),
        )
        return {
            baseTag: previousTag.name,
            baseSha: previousTag.commitSha,
            headSha: normalizedSha,
            firstRelease: false,
            commits,
        }
    }

    const roots = runGitImpl(['rev-list', '--max-parents=0', normalizedSha])
        .split(/\r?\n/)
        .filter(Boolean)
        .map((sha) => sha.toLowerCase())
    if (roots.length !== 1 || !firstParent.includes(roots[0])) {
        throw new Error('The first-release Git range has no single verifiable initial commit')
    }
    const commits = parseCommitLog(
        runGitImpl(['log', '--no-merges', '--reverse', '--format=%H%x09%s', normalizedSha]),
    )
    return {
        baseTag: null,
        baseSha: roots[0],
        headSha: normalizedSha,
        firstRelease: true,
        commits,
    }
}

const escapeMarkdown = (value) =>
    value
        .replaceAll('\\', '\\\\')
        .replaceAll('`', '\\`')
        .replaceAll('[', '\\[')
        .replaceAll(']', '\\]')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('\n', ' ')
        .slice(0, 200)

export const formatReleasePreview = (preview) => {
    const displayedCommits = preview.range.commits.slice(0, 100)
    const omittedCount = preview.range.commits.length - displayedCommits.length
    const rangeDescription = preview.range.firstRelease
        ? `initial commit ${preview.range.baseSha} (included) through ${preview.sourceSha}`
        : `${preview.range.baseTag} (${preview.range.baseSha}) through ${preview.sourceSha}`
    const commitLines = displayedCommits.length
        ? displayedCommits.map(
              ({ sha, subject }) => `- \`${sha}\` ${escapeMarkdown(subject || '(no subject)')}`,
          )
        : ['- No non-merge commits in the verified range.']
    if (omittedCount > 0) commitLines.push(`- ${omittedCount} additional commits omitted.`)

    const evidenceLines = [
        `- Main branch tip: \`${preview.sourceSha}\``,
        `- Successful push CI run: [#${preview.ci.runId}](https://github.com/${preview.repository}/actions/runs/${preview.ci.runId})`,
        ...REQUIRED_MAIN_JOBS.map((job) => `  - ${job}: passed`),
        `- package.json version at source SHA: \`${preview.packageVersion}\` (matches input)`,
        `- Proposed tag: \`${preview.tag}\` (not present)`,
        `- Verified Git range: ${rangeDescription}`,
        preview.migrationEvidence.verified
            ? `- Staging migration evidence: [run #${preview.migrationEvidence.runId}](${preview.migrationEvidence.url}) succeeded for \`${preview.migrationEvidence.sourceSha}\`.`
            : `- Staging migration evidence: not verified (${preview.migrationEvidence.reason})`,
        ...Object.entries(preview.issueStates).map(
            ([issueNumber, state]) => `- Issue #${issueNumber}: ${state}.`,
        ),
    ]
    const blockerLines = preview.blockers.map((blocker) => `- ${blocker}`)

    return [
        `## Read-only release preview: \`${preview.tag}\``,
        '',
        'Preview only. This workflow does not create a tag or GitHub Release, publish a package, dispatch a migration or deployment, or confirm release success.',
        '',
        `- Version: \`${preview.version}\``,
        `- Source SHA: \`${preview.sourceSha}\``,
        '',
        '### Validation evidence',
        '',
        ...evidenceLines,
        '',
        '### Proposed release notes',
        '',
        `Commits from ${rangeDescription}:`,
        '',
        ...commitLines,
        '',
        '### Missing prerequisites',
        '',
        ...(blockerLines.length ? blockerLines : ['- None reported by this preview.']),
        '',
        `### Final eligibility: **${preview.releaseEligible ? 'ELIGIBLE' : 'BLOCKED'}**`,
        '',
        'A generated preview is not a successful release.',
        '',
    ].join('\n')
}

const createGitHubReader = ({ repository, token, fetchImpl }) => {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository ?? '') || !token) {
        throw new Error('GITHUB_REPOSITORY and GITHUB_TOKEN are required')
    }

    const headers = {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
    }
    const safeFetch = (url, options = {}) =>
        fetchImpl(url, {
            ...options,
            method: 'GET',
            redirect: 'error',
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        })
    const pathFor = (path) => `${GITHUB_API}/repos/${repository}${path}`

    return {
        safeFetch,
        async getJson(path, { allowNotFound = false } = {}) {
            const response = await safeFetch(pathFor(path), { headers })
            if (allowNotFound && response.status === 404) return null
            if (!response.ok) throw new GitHubApiError(response.status)
            return response.json()
        },
    }
}

const resolveRemoteTagCommit = async (getJson, tagName) => {
    let ref = await getJson(`/git/ref/tags/${encodeURIComponent(tagName)}`, {
        allowNotFound: true,
    })
    if (!ref) return null
    let object = ref.object
    for (let depth = 0; depth < 8; depth += 1) {
        if (object?.type === 'commit' && SHA_PATTERN.test(object.sha ?? '')) {
            return object.sha.toLowerCase()
        }
        if (object?.type !== 'tag' || !SHA_PATTERN.test(object.sha ?? '')) {
            throw new Error('The prior release tag does not resolve to a commit')
        }
        const annotatedTag = await getJson(`/git/tags/${object.sha}`)
        object = annotatedTag.object
    }
    throw new Error('The prior release tag has too many nested tag objects')
}

const isAncestor = (baseSha, headSha, runGitImpl) => {
    try {
        runGitImpl(['merge-base', '--is-ancestor', baseSha, headSha])
        return true
    } catch (error) {
        if (error?.status === 1) return false
        throw new Error('The staging migration revision ancestry could not be verified')
    }
}

const verifyStagingMigrationEvidence = async ({
    runId,
    repository,
    getJson,
    sourceSha,
    runGitImpl,
}) => {
    if (!runId) {
        return { verified: false, reason: 'No staging migration run was selected.' }
    }

    try {
        const run = await getJson(`/actions/runs/${runId}`, { allowNotFound: true })
        if (!run) return { verified: false, reason: 'The selected migration run was not found.' }
        if (
            run.name !== 'Database migrations' ||
            run.path !== '.github/workflows/migrate-database.yml' ||
            run.event !== 'workflow_dispatch' ||
            run.head_branch !== 'staging' ||
            run.conclusion !== 'success'
        ) {
            return {
                verified: false,
                reason: 'The selected run is not a successful manual staging migration.',
            }
        }
        const title = /^Migrate staging at ([0-9a-f]{40})$/.exec(run.display_title ?? '')
        if (!title || run.head_sha?.toLowerCase() !== title[1]) {
            return {
                verified: false,
                reason: 'The migration run does not attest its exact staging source SHA.',
            }
        }
        const migrationSha = title[1]
        if (!isAncestor(migrationSha, sourceSha, runGitImpl)) {
            return {
                verified: false,
                reason: 'The staging migration source is not contained in the selected main revision.',
            }
        }
        const jobsResponse = await getJson(`/actions/runs/${run.id}/jobs?per_page=100`)
        const jobs = new Map(jobsResponse.jobs?.map((job) => [job.name, job]) ?? [])
        for (const name of REQUIRED_MIGRATION_JOBS) {
            if (jobs.get(name)?.conclusion !== 'success') {
                return {
                    verified: false,
                    reason: `The staging migration run did not pass: ${name}.`,
                }
            }
        }
        return {
            verified: true,
            runId: run.id,
            sourceSha: migrationSha,
            url: `https://github.com/${repository}/actions/runs/${run.id}`,
        }
    } catch (error) {
        if (error instanceof GitHubApiError) {
            return {
                verified: false,
                reason: `Staging migration evidence could not be verified (HTTP ${error.status}).`,
            }
        }
        throw error
    }
}

export const createReleasePreview = async ({
    eventName,
    workflowRef,
    version,
    sourceSha,
    stagingMigrationRunId,
    repository,
    token,
    fetchImpl = fetch,
    runGitImpl = runGit,
}) => {
    const request = validateReleaseRequest({
        eventName,
        workflowRef,
        version,
        sourceSha,
        stagingMigrationRunId,
    })
    const { getJson, safeFetch } = createGitHubReader({ repository, token, fetchImpl })
    const ci = await verifyCiRun({
        repository,
        token,
        commitSha: request.sourceSha,
        environment: 'production',
        fetchImpl: safeFetch,
    })
    const tag = `v${request.version}`
    const [packageFile, conflictingTag] = await Promise.all([
        getJson(`/contents/package.json?ref=${request.sourceSha}`),
        getJson(`/git/ref/tags/${encodeURIComponent(tag)}`, { allowNotFound: true }),
    ])
    if (conflictingTag) throw new Error(`Release tag ${tag} already exists`)
    if (packageFile.encoding !== 'base64' || typeof packageFile.content !== 'string') {
        throw new Error('package.json at the selected revision could not be verified')
    }
    let packageVersion
    try {
        packageVersion = JSON.parse(
            Buffer.from(packageFile.content, 'base64').toString('utf8'),
        ).version
    } catch {
        throw new Error('package.json at the selected revision is not valid JSON')
    }
    if (packageVersion !== request.version) {
        throw new Error(
            `Release version mismatch: input ${request.version} does not match package.json ${packageVersion ?? '(missing)'}`,
        )
    }

    const range = buildReleaseRange({
        sourceSha: request.sourceSha,
        version: request.version,
        runGitImpl,
    })
    if (range.baseTag) {
        const remoteBaseSha = await resolveRemoteTagCommit(getJson, range.baseTag)
        if (remoteBaseSha !== range.baseSha) {
            throw new Error('The previous release tag does not match the verified Git range')
        }
    }

    const migrationEvidence = await verifyStagingMigrationEvidence({
        runId: stagingMigrationRunId,
        repository,
        getJson,
        sourceSha: request.sourceSha,
        runGitImpl,
    })
    const issueStates = {}
    for (const issueNumber of [1, 2, 23]) {
        const issue = await getJson(`/issues/${issueNumber}`)
        if (issue.state !== 'open' && issue.state !== 'closed') {
            throw new Error(`Issue #${issueNumber} has an unrecognized state`)
        }
        issueStates[issueNumber] = issue.state
    }

    const blockers = []
    for (const issueNumber of [1, 2, 23]) {
        if (issueStates[issueNumber] !== 'closed') {
            blockers.push(`Issue #${issueNumber} remains open.`)
        }
    }
    if (!migrationEvidence.verified) blockers.push(migrationEvidence.reason)
    blockers.push(
        'Staging application acceptance and deployed smoke-test evidence are not verified by this preview; a successful main CI run or migration run is not a substitute.',
    )
    blockers.push(
        'Production Environment approval, service credentials, and Render/Supabase/database isolation have not been verified by this read-only preview.',
    )
    blockers.push(
        'The existing manual production dispatch is not gated by this preview; all production deployment paths still need the same release prerequisites.',
    )
    blockers.push(
        'Production migration recovery, exact deployed commit, health/readiness, concurrency, ambiguous outcomes, and rollback remain unverified.',
    )

    return {
        previewGenerated: true,
        releaseEligible: false,
        repository,
        version: request.version,
        tag,
        sourceSha: request.sourceSha,
        packageVersion,
        ci,
        range,
        migrationEvidence,
        issueStates,
        blockers,
    }
}

export const runReleasePreview = async (environment = process.env) => {
    try {
        const preview = await createReleasePreview({
            eventName: environment['GITHUB_EVENT_NAME'],
            workflowRef: environment['GITHUB_REF_NAME'],
            version: environment['RELEASE_VERSION'],
            sourceSha: environment['RELEASE_SOURCE_SHA'],
            stagingMigrationRunId: environment['STAGING_MIGRATION_RUN_ID'],
            repository: environment['GITHUB_REPOSITORY'],
            token: environment['GITHUB_TOKEN'],
        })
        const summary = formatReleasePreview(preview)
        if (environment['GITHUB_STEP_SUMMARY']) {
            appendFileSync(environment['GITHUB_STEP_SUMMARY'], summary, {
                encoding: 'utf8',
                mode: 0o600,
            })
        } else {
            console.log(summary)
        }
        console.log(
            JSON.stringify({
                previewGenerated: true,
                version: preview.version,
                sourceSha: preview.sourceSha,
                eligibility: 'blocked',
                blockerCount: preview.blockers.length,
            }),
        )
    } catch (error) {
        console.error(`Release preview failed: ${error.message}`)
        process.exitCode = 1
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    await runReleasePreview()
}
