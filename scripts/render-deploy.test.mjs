import { describe, expect, it } from 'vitest'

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

describe('Render deployment orchestration', () => {
    it('rejects missing configuration and production from a non-main ref', () => {
        expect(() => validateConfig({ ...config, apiKey: undefined })).toThrow(
            'Missing deployment configuration',
        )
        expect(() =>
            validateConfig({ ...config, environment: 'production', refName: 'staging' }),
        ).toThrow('Production deployment requires the main branch')
    })

    it('deploys the requested commit and runs health/readiness smoke tests', async () => {
        const calls = []
        const fetchImpl = async (url, options) => {
            calls.push({ url, options })
            if (options?.method === 'POST') {
                expect(JSON.parse(options.body)).toEqual({ commitId: config.commitSha })
                return response(201, { id: 'dep-1' })
            }
            if (url.endsWith('/deploys/dep-1')) {
                return response(200, {
                    id: 'dep-1',
                    status: 'live',
                    commit: { id: config.commitSha },
                })
            }
            return response(200, { status: 'ok' })
        }
        const result = await deployToRender({
            config,
            fetchImpl,
            sleepImpl: async () => {},
            pollIntervalMs: 0,
        })
        expect(result).toEqual({
            deploymentId: 'dep-1',
            requestedCommit: config.commitSha,
            deployedCommit: config.commitSha,
            status: 'live',
        })
        expect(calls).toHaveLength(4)
    })

    it('fails a failed deployment', async () => {
        const fetchImpl = async (url, options) =>
            options?.method === 'POST'
                ? response(201, { id: 'dep-failed' })
                : response(200, {
                      id: 'dep-failed',
                      status: 'build_failed',
                      commit: { id: config.commitSha },
                  })
        await expect(
            deployToRender({ config, fetchImpl, sleepImpl: async () => {}, pollIntervalMs: 0 }),
        ).rejects.toThrow('build_failed')
    })

    it('fails on timeout, commit mismatch, and smoke-test failure', async () => {
        const deployment = (status, commit = config.commitSha) =>
            response(200, { id: 'dep', status, commit: { id: commit } })
        const timeoutFetch = async (url, options) =>
            options?.method === 'POST'
                ? response(201, { id: 'dep' })
                : deployment('build_in_progress')
        await expect(
            deployToRender({
                config,
                fetchImpl: timeoutFetch,
                sleepImpl: async () => {},
                pollAttempts: 2,
                pollIntervalMs: 0,
            }),
        ).rejects.toThrow('timed out')

        const mismatchFetch = async (url, options) =>
            options?.method === 'POST'
                ? response(201, { id: 'dep' })
                : deployment('live', 'b'.repeat(40))
        await expect(
            deployToRender({ config, fetchImpl: mismatchFetch, sleepImpl: async () => {} }),
        ).rejects.toThrow('does not match')

        const smokeFetch = async (url, options) => {
            if (options?.method === 'POST') return response(201, { id: 'dep' })
            if (url.endsWith('/deploys/dep')) return deployment('live')
            return response(500, { error: 'synthetic failure' })
        }
        await expect(
            deployToRender({ config, fetchImpl: smokeFetch, sleepImpl: async () => {} }),
        ).rejects.toThrow('/health smoke test failed')
    })

    it('retries transient Render API failures but fails permanent errors', async () => {
        let attempts = 0
        const fetchImpl = async (url, options) => {
            attempts += 1
            if (options?.method === 'POST' && attempts < 2) return response(503, {})
            if (options?.method === 'POST') return response(201, { id: 'dep' })
            if (url.endsWith('/deploys/dep')) {
                return response(200, {
                    id: 'dep',
                    status: 'live',
                    commit: { id: config.commitSha },
                })
            }
            return response(200, { status: 'ok' })
        }
        const result = await deployToRender({
            config,
            fetchImpl,
            sleepImpl: async () => {},
            pollIntervalMs: 0,
        })
        expect(result.status).toBe('live')

        await expect(
            deployToRender({
                config,
                fetchImpl: async () => response(401, {}),
                sleepImpl: async () => {},
            }),
        ).rejects.toThrow('HTTP 401')
    })
})
