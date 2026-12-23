#!/usr/bin/env node

import { pathToFileURL } from 'node:url'

const RENDER_API_URL = 'https://api.render.com/v1'
const DEFAULT_SAFE_RETRIES = 3
const DEFAULT_SMOKE_RETRIES = 3
const DEFAULT_POLL_ATTEMPTS = 60
const DEFAULT_POLL_INTERVAL_MS = 30_000
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000
const SUCCESS_STATUS = 'live'
const FAILURE_STATUSES = new Set([
    'build_failed',
    'canceled',
    'deactivated',
    'pre_deploy_failed',
    'update_failed',
])
const ACTIVE_STATUSES = new Set([
    'build_in_progress',
    'created',
    'pre_deploy_in_progress',
    'queued',
    'update_in_progress',
])

export class DeploymentError extends Error {
    constructor(message, details = {}) {
        super(message)
        this.name = 'DeploymentError'
        this.details = details
    }
}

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

class HttpRequestError extends Error {
    constructor(status) {
        super(`Render API request failed (HTTP ${status})`)
        this.status = status
    }
}

const withRequestTimeout = async (operation, timeoutMs) => {
    const controller = new AbortController()
    let timer
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
            controller.abort()
            reject(new Error(`Request timed out after ${timeoutMs}ms`))
        }, timeoutMs)
    })
    try {
        return await Promise.race([operation(controller.signal), timeout])
    } finally {
        clearTimeout(timer)
    }
}

const requestJson = async (
    fetchImpl,
    url,
    options,
    {
        retries = DEFAULT_SAFE_RETRIES,
        sleepImpl = sleep,
        requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    } = {},
) => {
    let lastError
    for (let attempt = 0; attempt < retries; attempt += 1) {
        try {
            return await withRequestTimeout(async (signal) => {
                const response = await fetchImpl(url, { ...options, signal })
                const body = await parseJson(response)
                if (!response.ok) throw new HttpRequestError(response.status)
                return body
            }, requestTimeoutMs)
        } catch (error) {
            if (error instanceof HttpRequestError && !isTransientStatus(error.status)) {
                throw error
            }
            if (attempt === retries - 1) throw error
            lastError = error
        }
        await sleepImpl(2 ** attempt * 1_000)
    }
    throw lastError ?? new Error('Render API request failed')
}

export const validateConfig = (config) => {
    const required = ['apiKey', 'serviceId', 'apiBaseUrl', 'environment', 'commitSha', 'refName']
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
    const expectedBranch = config.environment === 'production' ? 'main' : 'staging'
    if (config.refName !== expectedBranch) {
        throw new Error(`${config.environment} deployment requires the ${expectedBranch} branch`)
    }
}

const deploymentCommit = (deployment) => deployment.commit?.id

const renderHeaders = (apiKey) => ({
    Accept: 'application/json',
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
})

const pollDeployment = async ({
    fetchImpl,
    serviceId,
    deploymentId,
    apiKey,
    requestedCommit,
    sleepImpl = sleep,
    maxAttempts = DEFAULT_POLL_ATTEMPTS,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    onObserved = () => {},
}) => {
    const deploymentUrl = `${RENDER_API_URL}/services/${encodeURIComponent(serviceId)}/deploys/${encodeURIComponent(deploymentId)}`
    let lastObserved = {}
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const deployment = await requestJson(
            fetchImpl,
            deploymentUrl,
            { method: 'GET', headers: renderHeaders(apiKey) },
            { sleepImpl, requestTimeoutMs },
        )
        const actualCommit = deploymentCommit(deployment)
        lastObserved = {
            deploymentStatus: deployment.status ?? 'unknown',
            actualDeployedCommit: actualCommit ?? null,
        }
        onObserved(deployment)
        if (actualCommit !== requestedCommit) {
            throw new DeploymentError(
                'Render deployment commit does not match the requested commit',
                {
                    deploymentId,
                    deploymentStatus: deployment.status ?? 'unknown',
                    actualDeployedCommit: actualCommit ?? null,
                },
            )
        }
        if (deployment.status === SUCCESS_STATUS) return deployment
        if (FAILURE_STATUSES.has(deployment.status)) {
            throw new DeploymentError(`Render deployment failed with status ${deployment.status}`, {
                deploymentId,
                deploymentStatus: deployment.status,
                actualDeployedCommit: actualCommit ?? null,
            })
        }
        if (!ACTIVE_STATUSES.has(deployment.status)) {
            throw new DeploymentError(
                `Render returned an unknown deployment status: ${deployment.status}`,
                {
                    deploymentId,
                    deploymentStatus: deployment.status ?? 'unknown',
                    actualDeployedCommit: actualCommit ?? null,
                },
            )
        }
        if (attempt < maxAttempts - 1) await sleepImpl(pollIntervalMs)
    }
    throw new DeploymentError('Render deployment timed out', {
        deploymentId,
        ...lastObserved,
    })
}

const expectedSmokeBody = {
    '/health': (body) => body?.data?.status === 'ok',
    '/ready': (body) => body?.data?.status === 'ready' && body?.data?.database === 'connected',
}

const readSmokeResponse = async (response, path) => {
    const result = { path, status: response.status, passed: false }
    if (response.status !== 200) {
        result.error = `Expected HTTP 200, received HTTP ${response.status}`
        return result
    }
    let body
    try {
        body = await response.json()
    } catch {
        result.error = 'Response body was not valid JSON'
        return result
    }
    if (!expectedSmokeBody[path](body)) {
        result.error = 'Response body did not contain the required data fields'
        return result
    }
    result.passed = true
    return result
}

const runSmokeTests = async (
    fetchImpl,
    apiBaseUrl,
    {
        retries = DEFAULT_SMOKE_RETRIES,
        sleepImpl = sleep,
        requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    } = {},
) => {
    const results = []
    for (const path of ['/health', '/ready']) {
        let result
        let lastError
        for (let attempt = 0; attempt < retries; attempt += 1) {
            try {
                result = await withRequestTimeout(async (signal) => {
                    const response = await fetchImpl(`${apiBaseUrl}${path}`, { signal })
                    return readSmokeResponse(response, path)
                }, requestTimeoutMs)
                if (result.passed) break
                lastError = new Error(result.error)
            } catch (error) {
                lastError = error
            }
            if (attempt < retries - 1) await sleepImpl(2 ** attempt * 1_000)
        }
        if (!result?.passed) {
            const failedResult = result ?? {
                path,
                status: null,
                passed: false,
                error: lastError?.message ?? 'Smoke test failed',
            }
            results.push(failedResult)
            throw new DeploymentError(`${path} smoke test failed: ${failedResult.error}`, {
                smokeTests: results,
            })
        }
        results.push(result)
    }
    return results
}

const createDeployment = async ({
    fetchImpl,
    serviceId,
    apiKey,
    commitSha,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
}) => {
    const url = `${RENDER_API_URL}/services/${encodeURIComponent(serviceId)}/deploys`
    try {
        return await withRequestTimeout(async (signal) => {
            const response = await fetchImpl(url, {
                method: 'POST',
                headers: renderHeaders(apiKey),
                body: JSON.stringify({ commitId: commitSha }),
                signal,
            })
            const body = await parseJson(response)
            if (response.ok) {
                if (!body.id)
                    throw new DeploymentError('Render API response did not include a deployment ID')
                return body
            }
            if (isTransientStatus(response.status)) {
                throw new DeploymentError(
                    'Render deployment creation outcome is ambiguous; reconcile the service deploys before retrying',
                )
            }
            throw new DeploymentError(`Render deployment creation failed (HTTP ${response.status})`)
        }, requestTimeoutMs)
    } catch (error) {
        if (error instanceof DeploymentError) throw error
        throw new DeploymentError(
            `Render deployment creation outcome is ambiguous; reconcile the service deploys before retrying`,
        )
    }
}

export const deployToRender = async ({
    config,
    fetchImpl = fetch,
    sleepImpl = sleep,
    pollAttempts = DEFAULT_POLL_ATTEMPTS,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
}) => {
    const deploymentConfig = config ?? {}
    const result = {
        environment: deploymentConfig.environment ?? null,
        requestedCommit: deploymentConfig.commitSha ?? null,
        actualDeployedCommit: null,
        deploymentId: null,
        deploymentStatus: 'not_started',
        smokeTests: [],
    }
    try {
        validateConfig(deploymentConfig)
        const deployment = await createDeployment({
            fetchImpl,
            serviceId: deploymentConfig.serviceId,
            apiKey: deploymentConfig.apiKey,
            commitSha: deploymentConfig.commitSha,
            requestTimeoutMs,
        })
        result.deploymentId = deployment.id
        result.deploymentStatus = deployment.status ?? 'created'
        result.actualDeployedCommit = deploymentCommit(deployment) ?? null
        const completed = await pollDeployment({
            fetchImpl,
            serviceId: deploymentConfig.serviceId,
            deploymentId: deployment.id,
            apiKey: deploymentConfig.apiKey,
            requestedCommit: deploymentConfig.commitSha,
            sleepImpl,
            maxAttempts: pollAttempts,
            pollIntervalMs,
            requestTimeoutMs,
            onObserved: (observed) => {
                result.deploymentId = deployment.id
                result.deploymentStatus = observed.status ?? 'unknown'
                result.actualDeployedCommit = deploymentCommit(observed) ?? null
            },
        })
        result.actualDeployedCommit = deploymentCommit(completed)
        result.deploymentStatus = completed.status
        result.smokeTests = await runSmokeTests(fetchImpl, deploymentConfig.apiBaseUrl, {
            sleepImpl,
            requestTimeoutMs,
        })
        return result
    } catch (error) {
        if (error instanceof DeploymentError) {
            Object.assign(result, error.details)
        }
        throw new DeploymentError(error.message, result)
    }
}

const runCli = async () => {
    const config = {
        apiKey: process.env.RENDER_API_KEY,
        serviceId: process.env.RENDER_SERVICE_ID,
        apiBaseUrl: process.env.API_BASE_URL,
        environment: process.env.DEPLOYMENT_ENV,
        commitSha: process.env.COMMIT_SHA,
        refName: process.env.GITHUB_REF_NAME,
    }
    try {
        console.log(JSON.stringify(await deployToRender({ config })))
    } catch (error) {
        console.error(JSON.stringify({ ...error.details, error: error.message }))
        process.exitCode = 1
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    await runCli()
}
