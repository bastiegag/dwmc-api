import type { MiddlewareHandler } from 'hono'

import { env } from '../../config/env.js'
import { errorResponse } from '../http/api-response.js'
import type { AppBindings, AuthUser } from '../../types/app.js'

export type RateLimitGroup = 'auth' | 'expensive' | 'mutation' | 'read'

export type RateLimitDecision = {
    allowed: boolean
    limit: number
    remaining: number
    retryAfterSeconds: number
}

type RateLimitEntry = {
    count: number
    windowStartedAt: number
    lastSeenAt: number
}

export type RateLimiterOptions = {
    windowMs: number
    maxKeys: number
    now?: () => number
}

export class RateLimiter {
    private readonly entries = new Map<string, RateLimitEntry>()
    private readonly now: () => number

    constructor(private readonly options: RateLimiterOptions) {
        this.now = options.now ?? Date.now
    }

    consume(key: string, limit: number): RateLimitDecision {
        const now = this.now()
        let entry = this.entries.get(key)

        if (!entry) {
            if (this.entries.size >= this.options.maxKeys) this.evictLeastRecentlySeen()
            entry = { count: 0, windowStartedAt: now, lastSeenAt: now }
            this.entries.set(key, entry)
        } else if (now - entry.windowStartedAt >= this.options.windowMs) {
            entry.count = 0
            entry.windowStartedAt = now
        }

        entry.count += 1
        entry.lastSeenAt = now
        const allowed = entry.count <= limit
        const retryAfterSeconds = Math.max(
            1,
            Math.ceil((entry.windowStartedAt + this.options.windowMs - now) / 1000),
        )

        return {
            allowed,
            limit,
            remaining: Math.max(0, limit - entry.count),
            retryAfterSeconds,
        }
    }

    clear() {
        this.entries.clear()
    }

    get size() {
        return this.entries.size
    }

    private evictLeastRecentlySeen() {
        let oldestKey: string | undefined
        let oldestTimestamp = Number.POSITIVE_INFINITY

        for (const [key, entry] of this.entries) {
            if (entry.lastSeenAt < oldestTimestamp) {
                oldestKey = key
                oldestTimestamp = entry.lastSeenAt
            }
        }

        if (oldestKey) this.entries.delete(oldestKey)
    }
}

const routeGroupFor = (path: string, method: string): RateLimitGroup => {
    if (path.startsWith('/api/v1/auth/')) return 'auth'
    if (path === '/api/v1/summary/monthly' || path === '/api/v1/transactions/overview') {
        return 'expensive'
    }
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') return 'mutation'
    return 'read'
}

const limits = {
    auth: env.RATE_LIMIT_AUTH_PER_MINUTE,
    expensive: env.RATE_LIMIT_EXPENSIVE_PER_MINUTE,
    mutation: env.RATE_LIMIT_MUTATION_PER_MINUTE,
    read: env.RATE_LIMIT_READ_PER_MINUTE,
}

const anonymousLimiter = new RateLimiter({
    windowMs: env.RATE_LIMIT_WINDOW_SECONDS * 1000,
    maxKeys: env.RATE_LIMIT_MAX_KEYS,
})
const authenticatedLimiter = new RateLimiter({
    windowMs: env.RATE_LIMIT_WINDOW_SECONDS * 1000,
    maxKeys: env.RATE_LIMIT_MAX_KEYS,
})

const rateLimitResponse = (
    c: Parameters<MiddlewareHandler<AppBindings>>[0],
    decision: RateLimitDecision,
    identityType: 'anonymous' | 'user',
) => {
    c.header('Retry-After', String(decision.retryAfterSeconds))
    c.header('X-RateLimit-Limit', String(decision.limit))
    c.header('X-RateLimit-Remaining', String(decision.remaining))
    console.warn(
        JSON.stringify({
            event: 'rate_limit_exceeded',
            requestId: c.get('requestId'),
            method: c.req.method,
            path: new URL(c.req.url).pathname,
            identityType,
            limit: decision.limit,
            retryAfterSeconds: decision.retryAfterSeconds,
        }),
    )
    return c.json(errorResponse('RATE_LIMITED', 'Too many requests. Please try again later.'), 429)
}

const enforce = (
    c: Parameters<MiddlewareHandler<AppBindings>>[0],
    limiter: RateLimiter,
    key: string,
    group: RateLimitGroup,
    limit: number,
    identityType: 'anonymous' | 'user',
) => {
    const decision = limiter.consume(`${group}:${key}`, limit)
    return decision.allowed ? undefined : rateLimitResponse(c, decision, identityType)
}

/**
 * Applies the anonymous bucket before authentication. The forwarding headers
 * are intentionally ignored because this layer cannot verify their proxy.
 */
export const rateLimitMiddleware: MiddlewareHandler<AppBindings> = async (c, next) => {
    const path = new URL(c.req.url).pathname
    if (path === '/health' || path === '/ready') return next()

    const group = routeGroupFor(path, c.req.method)
    const limited = enforce(
        c,
        anonymousLimiter,
        'anonymous',
        group,
        env.RATE_LIMIT_ANONYMOUS_PER_MINUTE,
        'anonymous',
    )
    if (limited) return limited

    await next()
}

export const enforceAuthenticatedRateLimit = (
    c: Parameters<MiddlewareHandler<AppBindings>>[0],
    authUser: AuthUser,
) => {
    const path = new URL(c.req.url).pathname
    const group = routeGroupFor(path, c.req.method)
    return enforce(c, authenticatedLimiter, authUser.id, group, limits[group], 'user')
}

export const resetRateLimiters = () => {
    anonymousLimiter.clear()
    authenticatedLimiter.clear()
}

export const getRateLimiterSizes = () => ({
    anonymous: anonymousLimiter.size,
    authenticated: authenticatedLimiter.size,
})

export { routeGroupFor }
