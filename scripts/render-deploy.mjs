#!/usr/bin/env node

const RENDER_API_URL = 'https://api.render.com/v1'
const DEFAULT_API_RETRIES = 3
const DEFAULT_SMOKE_RETRIES = 3
const DEFAULT_POLL_ATTEMPTS = 60
const DEFAULT_POLL_INTERVAL_MS = 30_000
const SUCCESS_STATUS = 'live'
const FAILURE_STATUSES = new Set(['build_failed', 'canceled', 'deactivated', 'update_failed'])

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))

const isTransientStatus = (status) => status === 408 || status === 429 || status >= 500

const parseJson = async (response) => {
    const text = await response.text()
    if (!text) return {}
    try {
        return JSON.parse(text)
    } catch {
        throw new Error(`Render API returned invalid JSON (HTTP ${response.status})`)
    }
}

const requestJson = async (
    fetchImpl,
    url,
    options,
    { retries = DEFAULT_API_RETRIES, sleepImpl = sleep } = {},
) => {
    let lastError
    for (let attempt = 0; attempt < retries; attempt += 1) {
        try {
            const response = await fetchImpl(url, options)
            const body = await parseJson(response)
            if (response.ok) return body
            if (!isTransientStatus(response.status) || attempt === retries - 1) {
                throw new Error(`Render API request failed (HTTP ${response.status})`)
            }
            lastError = new Error(`Render API request failed transiently (HTTP ${response.status})`)
        } catch (error) {
            if (attempt === retries - 1) throw error
            lastError = error
        }
        await sleepImpl(2 ** attempt * 1_000)
    }
    throw lastError ?? new Error('Render API request failed')
}

export const validateConfig = (config) => {
    const required = ['apiKey', 'serviceId', 'apiBaseUrl', 'environment', 'commitSha']
    for (const name of required) {
        if (!config[name]) throw new Error(`Missing deployment configuration: ${name}`)
    }
    if (!/^https:\/\//.test(config.apiBaseUrl)) {
        throw new Error('API_BASE_URL must use HTTPS')
    }
    if (!/^[0-9a-f]{40}$/i.test(config.commitSha)) {
        throw new Error('COMMIT_SHA must be a 40-character Git commit SHA')
    }
    if (!['staging', 'production'].includes(config.environment)) {
        throw new Error('DEPLOYMENT_ENV must be staging or production')
    }
    if (config.environment === 'production' && config.refName !== 'main') {
        throw new Error('Production deployment requires the main branch')
    }
}

const deploymentCommit = (deployment) =>
    deployment.commit?.id ?? deployment.commitId ?? deployment.commit?.sha

const renderHeaders = (apiKey) => ({
    Accept: 'application/json',
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
})

const pollDeployment = async ({
    fetchImpl,
    deploymentUrl,
    apiKey,
    requestedCommit,
    sleepImpl = sleep,
    maxAttempts = DEFAULT_POLL_ATTEMPTS,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
}) => {
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const deployment = await requestJson(
            fetchImpl,
            deploymentUrl,
            { headers: renderHeaders(apiKey) },
            { sleepImpl },
        )
        const actualCommit = deploymentCommit(deployment)
        if (actualCommit !== requestedCommit) {
            throw new Error('Render deployment commit does not match the requested commit')
        }
        if (deployment.status === SUCCESS_STATUS) return deployment
        if (FAILURE_STATUSES.has(deployment.status)) {
            throw new Error(`Render deployment failed with status ${deployment.status}`)
        }
        if (attempt < maxAttempts - 1) await sleepImpl(pollIntervalMs)
    }
    throw new Error('Render deployment timed out')
}

const readSmokeResponse = async (response, expectedStatus, expectedBody) => {
    if (response.status !== expectedStatus) {
        throw new Error(`Smoke test returned HTTP ${response.status}; expected ${expectedStatus}`)
    }
    const body = await response.json()
    if (JSON.stringify(body) !== JSON.stringify(expectedBody)) {
        throw new Error('Smoke test returned an unexpected response body')
    }
}

const runSmokeTests = async (
    fetchImpl,
    apiBaseUrl,
    { retries = DEFAULT_SMOKE_RETRIES, sleepImpl = sleep } = {},
) => {
    for (const path of ['/health', '/ready']) {
        let lastError
        for (let attempt = 0; attempt < retries; attempt += 1) {
            try {
                const response = await fetchImpl(`${apiBaseUrl}${path}`)
                await readSmokeResponse(response, 200, { status: 'ok' })
                lastError = undefined
                break
            } catch (error) {
                lastError = error
                if (attempt < retries - 1) await sleepImpl(2 ** attempt * 1_000)
            }
        }
        if (lastError) throw new Error(`${path} smoke test failed: ${lastError.message}`)
    }
}

export const deployToRender = async ({
    config,
    fetchImpl = fetch,
    sleepImpl = sleep,
    pollAttempts = DEFAULT_POLL_ATTEMPTS,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
}) => {
    validateConfig(config)
    const serviceDeployUrl = `${RENDER_API_URL}/services/${encodeURIComponent(config.serviceId)}/deploys`
    const deployment = await requestJson(
        fetchImpl,
        serviceDeployUrl,
        {
            method: 'POST',
            headers: renderHeaders(config.apiKey),
            body: JSON.stringify({ commitId: config.commitSha }),
        },
        { sleepImpl },
    )
    const deploymentId = deployment.id
    if (!deploymentId) throw new Error('Render API response did not include a deployment ID')
    const completed = await pollDeployment({
        fetchImpl,
        deploymentUrl: `${RENDER_API_URL}/deploys/${encodeURIComponent(deploymentId)}`,
        apiKey: config.apiKey,
        requestedCommit: config.commitSha,
        sleepImpl,
        maxAttempts: pollAttempts,
        pollIntervalMs,
    })
    await runSmokeTests(fetchImpl, config.apiBaseUrl, { sleepImpl })
    return {
        deploymentId,
        requestedCommit: config.commitSha,
        deployedCommit: deploymentCommit(completed),
        status: completed.status,
    }
}

const config = {
    apiKey: process.env.RENDER_API_KEY,
    serviceId: process.env.RENDER_SERVICE_ID,
    apiBaseUrl: process.env.API_BASE_URL,
    environment: process.env.DEPLOYMENT_ENV,
    commitSha: process.env.COMMIT_SHA,
    refName: process.env.GITHUB_REF_NAME,
}

try {
    const result = await deployToRender(config)
    console.log(JSON.stringify(result))
} catch (error) {
    console.error(error.message)
    process.exitCode = 1
}
