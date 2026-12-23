#!/usr/bin/env node

const GITHUB_API = 'https://api.github.com'
const REQUIRED_JOBS = [
    'Lint, typecheck, test and build',
    'PostgreSQL integration tests',
    'Native production build',
]

export const verifyCiRun = async ({
    repository,
    token,
    commitSha,
    environment,
    runId,
    fetchImpl = fetch,
}) => {
    if (!repository || !token || !commitSha) {
        throw new Error('GITHUB_REPOSITORY, GITHUB_TOKEN, and COMMIT_SHA are required')
    }
    if (!/^[0-9a-f]{40}$/i.test(commitSha)) {
        throw new Error('COMMIT_SHA must be a 40-character Git commit SHA')
    }
    const branch = environment === 'production' ? 'main' : 'staging'
    const headers = {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
    }
    const getJson = async (path) => {
        const response = await fetchImpl(`${GITHUB_API}${path}`, { headers })
        if (!response.ok) throw new Error(`GitHub CI verification failed (HTTP ${response.status})`)
        return response.json()
    }
    const run = runId
        ? await getJson(`/repos/${repository}/actions/runs/${runId}`)
        : (
              await getJson(
                  `/repos/${repository}/actions/runs?event=push&branch=${branch}&status=completed&per_page=100`,
              )
          ).workflow_runs?.find(
              (candidate) => candidate.name === 'CI' && candidate.head_sha === commitSha,
          )
    if (!run) throw new Error(`No completed CI run found for ${branch} at ${commitSha}`)
    if (
        run.name !== 'CI' ||
        run.event !== 'push' ||
        run.head_branch !== branch ||
        run.head_sha !== commitSha ||
        run.conclusion !== 'success'
    ) {
        throw new Error('The selected revision does not have a successful push CI run')
    }
    const ref = await getJson(`/repos/${repository}/git/ref/heads/${branch}`)
    if (ref.object?.sha !== commitSha) {
        throw new Error(`The selected revision is stale for ${branch}`)
    }
    const jobs = await getJson(`/repos/${repository}/actions/runs/${run.id}/jobs?per_page=100`)
    const byName = new Map(jobs.jobs?.map((job) => [job.name, job]) ?? [])
    for (const name of REQUIRED_JOBS) {
        if (byName.get(name)?.conclusion !== 'success') {
            throw new Error(`Required CI job did not succeed: ${name}`)
        }
    }
    return { runId: run.id, commitSha, branch, jobs: REQUIRED_JOBS }
}

if (process.argv[1]?.endsWith('verify-ci-run.mjs')) {
    try {
        const result = await verifyCiRun({
            repository: process.env.GITHUB_REPOSITORY,
            token: process.env.GITHUB_TOKEN,
            commitSha: process.env.COMMIT_SHA,
            environment: process.env.DEPLOYMENT_ENV,
            runId: process.env.CI_RUN_ID,
        })
        console.log(JSON.stringify(result))
    } catch (error) {
        console.error(error.message)
        process.exitCode = 1
    }
}
