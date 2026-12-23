import { afterEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { AppBindings } from '../types/app.js'
import {
    enforceAuthenticatedRateLimit,
    RateLimiter,
    rateLimitMiddleware,
    resetRateLimiters,
    routeGroupFor,
} from '../shared/rate-limit/rate-limiter.js'

describe('RateLimiter', () => {
    it('enforces a fixed window and resets when the window expires', () => {
        let now = 1_000
        const limiter = new RateLimiter({ windowMs: 60_000, maxKeys: 10, now: () => now })

        expect(limiter.consume('client', 2)).toMatchObject({ allowed: true, remaining: 1 })
        expect(limiter.consume('client', 2)).toMatchObject({ allowed: true, remaining: 0 })
        expect(limiter.consume('client', 2)).toMatchObject({
            allowed: false,
            retryAfterSeconds: 60,
        })

        now += 60_000
        expect(limiter.consume('client', 2)).toMatchObject({ allowed: true, remaining: 1 })
    })

    it('evicts the least-recently-seen key at the configured bound', () => {
        let now = 1
        const limiter = new RateLimiter({ windowMs: 60_000, maxKeys: 2, now: () => now })

        limiter.consume('first', 10)
        now += 1
        limiter.consume('second', 10)
        now += 1
        limiter.consume('third', 10)

        expect(limiter.size).toBe(2)
        expect(limiter.consume('first', 10).remaining).toBe(9)
    })

    it('allows exactly the configured number of concurrent consumptions', async () => {
        const limiter = new RateLimiter({ windowMs: 60_000, maxKeys: 10 })
        const decisions = await Promise.all(
            Array.from({ length: 6 }, () => Promise.resolve(limiter.consume('client', 5))),
        )

        expect(decisions.filter(({ allowed }) => allowed)).toHaveLength(5)
        expect(decisions.at(-1)?.allowed).toBe(false)
    })
})

describe('rate-limit HTTP middleware', () => {
    afterEach(() => {
        resetRateLimiters()
        vi.restoreAllMocks()
    })

    it('leaves health and readiness probes unrestricted', async () => {
        const app = new Hono()
        app.use('*', rateLimitMiddleware)
        app.get('/health', (c) => c.text('ok'))
        app.get('/ready', (c) => c.text('ready'))

        for (const path of ['/health', '/ready']) {
            for (let index = 0; index < 3; index += 1) {
                expect((await app.request(path)).status).toBe(200)
            }
        }
    })

    it('returns the standard 429 response and headers for an authenticated user', async () => {
        const app = new Hono<AppBindings>()
        app.get('/api/v1/auth/login', (c) => {
            const limited = enforceAuthenticatedRateLimit(c, { id: 'synthetic-user' })
            return limited ?? c.text('ok')
        })
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

        for (let index = 0; index < 10; index += 1) {
            expect((await app.request('/api/v1/auth/login')).status).toBe(200)
        }

        const response = await app.request('/api/v1/auth/login')
        expect(response.status).toBe(429)
        expect(response.headers.get('Retry-After')).toBeTruthy()
        expect(response.headers.get('X-RateLimit-Limit')).toBe('10')
        expect(response.headers.get('X-RateLimit-Remaining')).toBe('0')
        expect(await response.json()).toEqual({
            error: {
                code: 'RATE_LIMITED',
                message: 'Too many requests. Please try again later.',
            },
        })
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('"event":"rate_limit_exceeded"'))
    })

    it('isolates authenticated users and ignores forwarding headers for anonymous traffic', async () => {
        const app = new Hono()
        app.use('*', rateLimitMiddleware)
        app.get('/api/v1/profile', (c) => c.text('ok'))

        const authenticated = new RateLimiter({ windowMs: 60_000, maxKeys: 10 })
        expect(authenticated.consume('read:user-a', 1).allowed).toBe(true)
        expect(authenticated.consume('read:user-b', 1).allowed).toBe(true)

        for (let index = 0; index < 300; index += 1) {
            expect(
                (
                    await app.request('/api/v1/profile', {
                        headers: { 'X-Forwarded-For': `198.51.100.${index}` },
                    })
                ).status,
            ).toBe(200)
        }
        expect(
            (
                await app.request('/api/v1/profile', {
                    headers: { 'CF-Connecting-IP': '203.0.113.1' },
                })
            ).status,
        ).toBe(429)
    })
})

describe('routeGroupFor', () => {
    it('classifies sensitive routes before general method groups', () => {
        expect(routeGroupFor('/api/v1/auth/login', 'POST')).toBe('auth')
        expect(routeGroupFor('/api/v1/summary/monthly', 'GET')).toBe('expensive')
        expect(routeGroupFor('/api/v1/accounts', 'POST')).toBe('mutation')
        expect(routeGroupFor('/api/v1/accounts', 'GET')).toBe('read')
    })
})
