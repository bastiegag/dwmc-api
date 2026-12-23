import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { prisma } from '../db/prisma.js'
import { app } from '../app.js'

const AUTH_USERS = {
    one: {
        token: 'integration-token-one',
        id: 'integration-http-user-one',
        email: 'one@example.com',
    },
    two: {
        token: 'integration-token-two',
        id: 'integration-http-user-two',
        email: 'two@example.com',
    },
} as const

vi.mock('../lib/supabase.js', () => ({
    supabase: {
        auth: {
            getUser: vi.fn(async (token: string) => {
                const user = Object.values(AUTH_USERS).find(
                    (candidate) => candidate.token === token,
                )
                return user
                    ? { data: { user: { id: user.id, email: user.email } }, error: null }
                    : { data: { user: null }, error: { message: 'Invalid token' } }
            }),
        },
    },
}))

type TestUser = (typeof AUTH_USERS)[keyof typeof AUTH_USERS]

type Fixture = {
    sectionId: string
    categoryId: string
    accountId: string
    budgetSectionId: string
    budgetId: string
    transactionId: string
}

const clearDatabase = async () => {
    await prisma.$transaction([
        prisma.transaction.deleteMany(),
        prisma.budget.deleteMany(),
        prisma.budgetSection.deleteMany(),
        prisma.category.deleteMany(),
        prisma.section.deleteMany(),
        prisma.account.deleteMany(),
        prisma.userProfile.deleteMany(),
    ])
}

const request = async (
    user: TestUser,
    path: string,
    options: RequestInit = {},
): Promise<Response> => {
    const headers = new Headers(options.headers)
    headers.set('Authorization', `Bearer ${user.token}`)
    if (options.body) headers.set('Content-Type', 'application/json')

    return app.request(`http://integration.test${path}`, { ...options, headers })
}

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T

const createFixture = async (user: TestUser): Promise<Fixture> => {
    expect((await request(user, '/api/v1/auth/me')).status).toBe(200)

    const section = await request(user, '/api/v1/sections', {
        method: 'POST',
        body: JSON.stringify({ name: `Owned section ${user.id}`, color: '#123456' }),
    })
    expect(section.status).toBe(201)
    const sectionBody = await json<{ data: { id: string } }>(section)

    const category = await request(user, '/api/v1/categories', {
        method: 'POST',
        body: JSON.stringify({
            name: `Owned category ${user.id}`,
            icon: 'wallet',
            sectionId: sectionBody.data.id,
        }),
    })
    expect(category.status).toBe(201)
    const categoryBody = await json<{ data: { id: string } }>(category)

    const account = await request(user, '/api/v1/accounts', {
        method: 'POST',
        body: JSON.stringify({
            name: `Owned account ${user.id}`,
            currentBalance: 100,
            color: '#123456',
            icon: 'wallet',
        }),
    })
    expect(account.status).toBe(201)
    const accountBody = await json<{ data: { id: string } }>(account)

    const budgetSection = await request(user, '/api/v1/budget-sections', {
        method: 'POST',
        body: JSON.stringify({ name: `Owned budget section ${user.id}`, month: '2026-06' }),
    })
    expect(budgetSection.status).toBe(201)
    const budgetSectionBody = await json<{ data: { id: string } }>(budgetSection)

    const budget = await request(user, '/api/v1/budgets', {
        method: 'POST',
        body: JSON.stringify({
            categoryId: categoryBody.data.id,
            budgetSectionId: budgetSectionBody.data.id,
            month: '2026-06',
            amount: 50,
        }),
    })
    expect(budget.status).toBe(201)
    const budgetBody = await json<{ data: { id: string } }>(budget)

    const transaction = await request(user, '/api/v1/transactions', {
        method: 'POST',
        body: JSON.stringify({
            type: 'EXPENSE',
            amount: 10,
            date: '2026-06-15',
            accountId: accountBody.data.id,
            categoryId: categoryBody.data.id,
            merchant: `Synthetic merchant ${user.id}`,
        }),
    })
    expect(transaction.status).toBe(201)
    const transactionBody = await json<{ data: { id: string } }>(transaction)

    return {
        sectionId: sectionBody.data.id,
        categoryId: categoryBody.data.id,
        accountId: accountBody.data.id,
        budgetSectionId: budgetSectionBody.data.id,
        budgetId: budgetBody.data.id,
        transactionId: transactionBody.data.id,
    }
}

describe('HTTP cross-user isolation', () => {
    beforeEach(clearDatabase)

    afterAll(async () => {
        await clearDatabase()
        await prisma.$disconnect()
    })

    it('isolates every user-owned resource and rejects linked foreign identifiers', async () => {
        const owner = AUTH_USERS.one
        const other = AUTH_USERS.two
        const ownerFixture = await createFixture(owner)
        const otherFixture = await createFixture(other)

        const ownerLists = await Promise.all([
            request(owner, '/api/v1/sections'),
            request(owner, '/api/v1/categories'),
            request(owner, '/api/v1/accounts'),
            request(owner, '/api/v1/budget-sections?month=2026-06'),
            request(owner, '/api/v1/budgets?month=2026-06'),
            request(owner, '/api/v1/transactions?month=2026-06'),
            request(owner, '/api/v1/summary/monthly?month=2026-06'),
        ])
        expect(ownerLists.every((response) => response.status === 200)).toBe(true)

        const ownerReads = await Promise.all([
            request(owner, `/api/v1/sections/${ownerFixture.sectionId}`),
            request(owner, `/api/v1/categories/${ownerFixture.categoryId}`),
            request(owner, `/api/v1/accounts/${ownerFixture.accountId}`),
            request(owner, `/api/v1/budgets/${ownerFixture.budgetId}`),
            request(owner, `/api/v1/transactions/${ownerFixture.transactionId}`),
            request(owner, '/api/v1/profile'),
        ])
        expect(ownerReads.every((response) => response.status === 200)).toBe(true)

        const foreignIds = [
            `/api/v1/sections/${ownerFixture.sectionId}`,
            `/api/v1/categories/${ownerFixture.categoryId}`,
            `/api/v1/accounts/${ownerFixture.accountId}`,
            `/api/v1/budgets/${ownerFixture.budgetId}`,
            `/api/v1/transactions/${ownerFixture.transactionId}`,
        ]
        for (const path of foreignIds) {
            const response = await request(other, path)
            expect(response.status).toBe(404)
            expect(await json<{ error: { code: string } }>(response)).toMatchObject({
                error: { code: 'NOT_FOUND' },
            })
        }

        const foreignLists = await Promise.all([
            request(other, '/api/v1/sections'),
            request(other, '/api/v1/categories'),
            request(other, '/api/v1/accounts'),
            request(other, '/api/v1/budget-sections?month=2026-06'),
            request(other, '/api/v1/budgets?month=2026-06'),
            request(other, '/api/v1/transactions?month=2026-06'),
            request(other, '/api/v1/summary/monthly?month=2026-06'),
        ])
        for (const response of foreignLists) {
            expect(response.status).toBe(200)
            expect(JSON.stringify(await response.json())).not.toContain(owner.id)
        }

        const snapshots = await Promise.all(
            foreignIds.map(
                async (path) => [path, await json<unknown>(await request(owner, path))] as const,
            ),
        )
        const ownerCollectionPaths = [
            '/api/v1/sections',
            '/api/v1/categories',
            '/api/v1/accounts',
            '/api/v1/budget-sections?month=2026-06',
            '/api/v1/budgets?month=2026-06',
            '/api/v1/transactions?month=2026-06',
        ]
        const collectionSnapshots = await Promise.all(
            ownerCollectionPaths.map(
                async (path) => [path, await json<unknown>(await request(owner, path))] as const,
            ),
        )
        const mutationAttempts: Array<{ path: string; body?: unknown }> = [
            {
                path: `/api/v1/sections/${ownerFixture.sectionId}`,
                body: { name: 'Rejected section update' },
            },
            {
                path: `/api/v1/categories/${ownerFixture.categoryId}`,
                body: { name: 'Rejected category update' },
            },
            {
                path: `/api/v1/accounts/${ownerFixture.accountId}`,
                body: { name: 'Rejected account update', currentBalance: 999 },
            },
            {
                path: `/api/v1/budget-sections/${ownerFixture.budgetSectionId}`,
                body: { name: 'Rejected budget section update' },
            },
            {
                path: `/api/v1/budgets/${ownerFixture.budgetId}`,
                body: { amount: 999 },
            },
            {
                path: `/api/v1/transactions/${ownerFixture.transactionId}`,
                body: { amount: 999 },
            },
        ]

        for (const attempt of mutationAttempts) {
            const response = await request(other, attempt.path, {
                method: 'PATCH',
                body: JSON.stringify(attempt.body),
            })
            expect(response.status).toBe(404)
        }

        for (const path of foreignIds) {
            const response = await request(other, path, { method: 'DELETE' })
            expect(response.status).toBe(404)
        }

        const rejectedLinks = [
            {
                path: '/api/v1/categories',
                body: {
                    name: 'Rejected linked category',
                    icon: 'wallet',
                    sectionId: otherFixture.sectionId,
                },
                expectedStatus: 400,
                expectedCode: 'VALIDATION_ERROR',
            },
            {
                path: '/api/v1/budgets',
                body: {
                    categoryId: otherFixture.categoryId,
                    budgetSectionId: ownerFixture.budgetSectionId,
                    month: '2026-06',
                    amount: 1,
                },
                expectedStatus: 404,
                expectedCode: 'NOT_FOUND',
            },
            {
                path: '/api/v1/transactions',
                body: {
                    type: 'EXPENSE',
                    amount: 1,
                    date: '2026-06-16',
                    accountId: ownerFixture.accountId,
                    categoryId: otherFixture.categoryId,
                },
                expectedStatus: 404,
                expectedCode: 'NOT_FOUND',
            },
        ]
        for (const attempt of rejectedLinks) {
            const response = await request(owner, attempt.path, {
                method: 'POST',
                body: JSON.stringify(attempt.body),
            })
            expect(response.status).toBe(attempt.expectedStatus)
            expect(await json<{ error: { code: string } }>(response)).toMatchObject({
                error: { code: attempt.expectedCode },
            })
        }

        for (const [path, before] of snapshots) {
            expect(await json<unknown>(await request(owner, path))).toEqual(before)
        }
        for (const [path, before] of collectionSnapshots) {
            expect(await json<unknown>(await request(owner, path))).toEqual(before)
        }
    })
})
