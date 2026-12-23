import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { deployToRender, validateConfig } from './render-deploy.mjs'

const config = {
    apiKey: 'synthetic-key',
    serviceId: 'srv-synthetic',
    apiBaseUrl: 'https://api.example.test',
    environment: 'staging',
    commitSha: 'a'.repeat(40),
    refName: 'staging',
}

const response = (status, body) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    })

const liveDeployment = {
    id: 'dep-1',
    status: 'live',
    commit: { id: config.commitSha },
}

const smokeBodies = {
    '/health': { data: { status: 'ok' } },
    '/ready': { data: { status: 'ready', database: 'connected' } },
}

describe('Render deployment orchestration', () => {
    it('rejects missing configuration and incorrect environment branches', () => {
        expect(() => validateConfig({ ...config, apiKey: undefined })).toThrow(
            'Missing deployment configuration',
        )
        expect(() => validateConfig({ ...config, refName: 'main' })).toThrow(
            'staging deployment requires the staging branch',
        )
        expect(() =>
            validateConfig({ ...config, environment: 'production', refName: 'staging' }),
        ).toThrow('production deployment requires the main branch')
    })

    it('uses the exact Render polling endpoint and validates both response envelopes', async () => {
        const calls = []
        const fetchImpl = async (url, options) => {
            calls.push({ url, options })
            if (options?.method === 'POST') {
                expect(JSON.parse(options.body)).toEqual({ commitId: config.commitSha })
                return response(201, { id: 'dep-1', status: 'created' })
            }
            if (url.includes('/services/srv-synthetic/deploys/dep-1')) {
                expect(options.method).toBe('GET')
                return response(200, liveDeployment)
            }
            const path = new URL(url).pathname
            return response(200, smokeBodies[path])
        }
        const result = await deployToRender({
            config,
            fetchImpl,
            sleepImpl: async () => {},
            pollIntervalMs: 0,
        })
        expect(result).toMatchObject({
            environment: 'staging',
            requestedCommit: config.commitSha,
            actualDeployedCommit: config.commitSha,
            deploymentId: 'dep-1',
            deploymentStatus: 'live',
        })
        expect(result.smokeTests).toEqual([
            { path: '/health', status: 200, passed: true },
            { path: '/ready', status: 200, passed: true },
        ])
        expect(calls[1]).toMatchObject({
            url: 'https://api.render.com/v1/services/srv-synthetic/deploys/dep-1',
            options: { method: 'GET' },
        })
    })

    it('rejects incorrect smoke response bodies and reports individual results', async () => {
        const fetchImpl = async (url, options) => {
            if (options?.method === 'POST') return response(201, { id: 'dep-1' })
            if (url.endsWith('/dep-1')) return response(200, liveDeployment)
            return response(200, { status: 'ok' })
        }
        await expect(
            deployToRender({ config, fetchImpl, sleepImpl: async () => {}, pollIntervalMs: 0 }),
        ).rejects.toMatchObject({
            message: expect.stringContaining('/health smoke test failed'),
            details: expect.objectContaining({
                smokeTests: [
                    expect.objectContaining({
                        path: '/health',
                        status: 200,
                        passed: false,
                    }),
                ],
            }),
        })
    })

    it('rejects terminal failures, unknown statuses, and commit mismatches', async () => {
        const deployment = (status, commit = config.commitSha) =>
            response(200, { id: 'dep-1', status, commit: { id: commit } })
        for (const status of ['build_failed', 'pre_deploy_failed', 'update_failed', 'canceled']) {
            const fetchImpl = async (url, options) =>
                options?.method === 'POST' ? response(201, { id: 'dep-1' }) : deployment(status)
            await expect(
                deployToRender({ config, fetchImpl, sleepImpl: async () => {}, pollIntervalMs: 0 }),
            ).rejects.toThrow(status)
        }
        const failedWithCommit = async (url, options) =>
            options?.method === 'POST' ? response(201, { id: 'dep-1' }) : deployment('build_failed')
        const failedDeployment = deployToRender({
            config,
            fetchImpl: failedWithCommit,
            sleepImpl: async () => {},
        })
        let failure
        try {
            await failedDeployment
        } catch (error) {
            failure = error
        }
        expect(failure).toMatchObject({
            details: {
                environment: 'staging',
                requestedCommit: config.commitSha,
                actualDeployedCommit: config.commitSha,
                deploymentId: 'dep-1',
                deploymentStatus: 'build_failed',
            },
        })
        expect(JSON.stringify(failure.details)).not.toContain(config.apiKey)

        const unknownFetch = async (url, options) =>
            options?.method === 'POST' ? response(201, { id: 'dep-1' }) : deployment('unexpected')
        await expect(
            deployToRender({ config, fetchImpl: unknownFetch, sleepImpl: async () => {} }),
        ).rejects.toThrow('unknown deployment status')

        const mismatchFetch = async (url, options) =>
            options?.method === 'POST'
                ? response(201, { id: 'dep-1' })
                : deployment('live', 'b'.repeat(40))
        await expect(
            deployToRender({ config, fetchImpl: mismatchFetch, sleepImpl: async () => {} }),
        ).rejects.toThrow('does not match')
    })

    it('uses bounded timeouts for reads and does not retry an ambiguous POST', async () => {
        const readTimeoutFetch = async (url, options) =>
            options?.method === 'POST' ? response(201, { id: 'dep-1' }) : new Promise(() => {})
        await expect(
            deployToRender({
                config,
                fetchImpl: readTimeoutFetch,
                sleepImpl: async () => {},
                requestTimeoutMs: 1,
            }),
        ).rejects.toThrow('Request timed out')

        let postAttempts = 0
        const ambiguousFetch = async (url, options) => {
            if (options?.method === 'POST') {
                postAttempts += 1
                throw new Error('connection reset after request')
            }
            return response(200, liveDeployment)
        }
        await expect(
            deployToRender({
                config,
                fetchImpl: ambiguousFetch,
                sleepImpl: async () => {},
            }),
        ).rejects.toThrow('ambiguous')
        expect(postAttempts).toBe(1)

        let serverErrorAttempts = 0
        const serverErrorFetch = async (url, options) => {
            if (options?.method === 'POST') {
                serverErrorAttempts += 1
                return response(503, {})
            }
            return response(200, liveDeployment)
        }
        await expect(
            deployToRender({
                config,
                fetchImpl: serverErrorFetch,
                sleepImpl: async () => {},
            }),
        ).rejects.toThrow('ambiguous')
        expect(serverErrorAttempts).toBe(1)

        let bodyTimeoutPostAttempts = 0
        const stalledBodyFetch = async (url, options) => {
            if (options?.method === 'POST') {
                bodyTimeoutPostAttempts += 1
                return new Response(
                    new ReadableStream({
                        pull: () => new Promise(() => {}),
                    }),
                    { status: 201 },
                )
            }
            return response(200, liveDeployment)
        }
        await expect(
            deployToRender({
                config,
                fetchImpl: stalledBodyFetch,
                sleepImpl: async () => {},
                requestTimeoutMs: 5,
            }),
        ).rejects.toThrow('ambiguous')
        expect(bodyTimeoutPostAttempts).toBe(1)
    })

    it('does not retry permanent HTTP errors', async () => {
        let pollAttempts = 0
        const fetchImpl = async (url, options) => {
            if (options?.method === 'POST') return response(201, { id: 'dep-1' })
            pollAttempts += 1
            return response(401, { error: 'not authorized' })
        }
        await expect(
            deployToRender({ config, fetchImpl, sleepImpl: async () => {} }),
        ).rejects.toThrow('HTTP 401')
        expect(pollAttempts).toBe(1)
    })

    it('times out polling and executes the CLI with synthetic configuration and network', async () => {
        const fetchImpl = async (url, options) =>
            options?.method === 'POST'
                ? response(201, { id: 'dep-1' })
                : response(200, { ...liveDeployment, status: 'queued' })
        await expect(
            deployToRender({
                config,
                fetchImpl,
                sleepImpl: async () => {},
                pollAttempts: 2,
                pollIntervalMs: 0,
            }),
        ).rejects.toThrow('timed out')

        const scriptPath = fileURLToPath(new URL('./render-deploy.mjs', import.meta.url))
        const mockFetchModule = `
            globalThis.fetch = async (input, options = {}) => {
                const url = String(input);
                if (url.endsWith('/services/srv-cli/deploys') && options.method === 'POST') {
                    const payload = JSON.parse(options.body);
                    if (payload.commitId !== '${config.commitSha}') throw new Error('Unexpected commit');
                    return new Response(JSON.stringify({ id: 'dep-cli', status: 'created' }), { status: 201 });
                }
                if (url.endsWith('/services/srv-cli/deploys/dep-cli') && options.method === 'GET') {
                    return new Response(JSON.stringify({
                        id: 'dep-cli',
                        status: 'live',
                        commit: { id: '${config.commitSha}' }
                    }), { status: 200 });
                }
                if (url === 'https://api.example.test/health') {
                    return new Response(JSON.stringify({ data: { status: 'ok' } }), { status: 200 });
                }
                if (url === 'https://api.example.test/ready') {
                    return new Response(JSON.stringify({
                        data: { status: 'ready', database: 'connected' }
                    }), { status: 200 });
                }
                throw new Error('Unexpected request; real network is disabled');
            };
        `
        const child = spawnSync(
            process.execPath,
            ['--import', `data:text/javascript,${encodeURIComponent(mockFetchModule)}`, scriptPath],
            {
                encoding: 'utf8',
                timeout: 5_000,
                env: {
                    ...process.env,
                    RENDER_API_KEY: 'synthetic-cli-secret',
                    RENDER_SERVICE_ID: 'srv-cli',
                    API_BASE_URL: 'https://api.example.test',
                    DEPLOYMENT_ENV: 'staging',
                    COMMIT_SHA: config.commitSha,
                    GITHUB_REF_NAME: 'staging',
                },
            },
        )
        expect(child.status).toBe(0)
        expect(child.stderr).toBe('')
        expect(child.stdout).toContain('"deploymentId":"dep-cli"')
        expect(child.stdout).toContain('"actualDeployedCommit":"' + config.commitSha + '"')
        expect(child.stdout).not.toContain('synthetic-cli-secret')
    })
})
