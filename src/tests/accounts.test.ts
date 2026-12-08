import { beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../app.js'
import { prisma } from '../db/prisma.js'
import { supabase } from '../lib/supabase.js'
import {
    TEST_AUTH_USER_1,
    TEST_AUTH_USER_2,
    authHeader,
    clone,
    createSupabaseGetUserMock,
} from './test-utils.js'

type SuccessBody<T> = { data: T }
type ErrorBody = { error: { code: string; message: string } }

vi.mock('../lib/supabase.js', () => ({
    supabase: {
        auth: {
            getUser: vi.fn(),
        },
    },
}))

vi.mock('../db/prisma.js', () => ({
    prisma: {
        $queryRaw: vi.fn(),
        $transaction: vi.fn(),
        userProfile: {
            upsert: vi.fn(),
        },
        account: {
            findMany: vi.fn(),
            findFirst: vi.fn(),
            create: vi.fn(),
            update: vi.fn(),
        },
    },
}))

type Profile = {
    id: string
    authUserId: string
    email: string | null
    firstName: string | null
    lastName: string | null
    currency: string
    locale: string
    createdAt: Date
    updatedAt: Date
}

type Account = {
    id: string
    userProfileId: string
    name: string
    currentBalance: number
    goal: number | null
    color: string
    icon: string
    isArchived: boolean
    createdAt: Date
    updatedAt: Date
}

type SerializedAccount = {
    id: string
    userProfileId: string
    name: string
    currentBalance: number
    goal: number | null
    color: string
    icon: string
    isArchived: boolean
    createdAt: string
    updatedAt: string
}

const TOKEN_USER_1 = TEST_AUTH_USER_1.token
const TOKEN_USER_2 = TEST_AUTH_USER_2.token

const profilesByAuthUserId = new Map<string, Profile>()
let accounts: Account[] = []
let accountCounter = 1

/* eslint-disable @typescript-eslint/no-explicit-any -- Vitest/Prisma mock interop */
const configureSupabaseMock = () => {
    ;(supabase.auth.getUser as any).mockImplementation(
        createSupabaseGetUserMock(undefined, 'Invalid JWT'),
    )
}

const configurePrismaMocks = () => {
    ;(prisma.$transaction as any).mockImplementation(async (operation: any) => operation(prisma))
    ;(prisma.$queryRaw as any).mockResolvedValue([])
    ;(prisma.userProfile.upsert as any).mockImplementation(
        async ({ where, update, create }: any) => {
            const existing = profilesByAuthUserId.get(where.authUserId)
            if (existing) {
                const next = {
                    ...existing,
                    email: update.email ?? existing.email,
                    updatedAt: new Date(),
                }
                profilesByAuthUserId.set(where.authUserId, next)
                return clone(next)
            }

            const profile: Profile = {
                id: `profile-${where.authUserId}`,
                authUserId: create.authUserId,
                email: create.email ?? null,
                firstName: null,
                lastName: null,
                currency: 'CAD',
                locale: 'fr-CA',
                createdAt: new Date(),
                updatedAt: new Date(),
            }
            profilesByAuthUserId.set(where.authUserId, profile)
            return clone(profile)
        },
    )
    ;(prisma.account.findMany as any).mockImplementation(async ({ where, orderBy }: any) => {
        let result = accounts.filter((account) => account.userProfileId === where.userProfileId)

        if (where.isArchived !== undefined) {
            result = result.filter((account) => account.isArchived === where.isArchived)
        }

        if (orderBy?.name === 'asc') {
            result = [...result].sort((a, b) => a.name.localeCompare(b.name))
        }

        return clone(result)
    })
    ;(prisma.account.findFirst as any).mockImplementation(async ({ where }: any) => {
        const found = accounts.find((account) => {
            if (typeof where.id === 'string' && account.id !== where.id) return false
            if (where.id && typeof where.id === 'object' && 'not' in where.id) {
                if (account.id === where.id.not) return false
            }
            if (where.userProfileId && account.userProfileId !== where.userProfileId) return false
            if (where.name !== undefined && account.name !== where.name) return false
            return true
        })

        return found ? clone(found) : null
    })
    ;(prisma.account.create as any).mockImplementation(async ({ data }: any) => {
        const now = new Date()
        const account: Account = {
            id: `account-${accountCounter++}`,
            userProfileId: data.userProfileId,
            name: data.name,
            currentBalance: data.currentBalance ?? 0,
            goal: data.goal ?? null,
            color: data.color,
            icon: data.icon,
            isArchived: false,
            createdAt: now,
            updatedAt: now,
        }

        accounts.push(account)
        return clone(account)
    })
    ;(prisma.account.update as any).mockImplementation(async ({ where, data }: any) => {
        const index = accounts.findIndex(
            (account) => account.id === where.id && account.userProfileId === where.userProfileId,
        )

        if (index < 0) {
            throw new Error('Account not found')
        }

        const current = accounts[index] as Account
        const next: Account = {
            ...current,
            ...(data.name !== undefined ? { name: data.name } : {}),
            ...(data.currentBalance !== undefined ? { currentBalance: data.currentBalance } : {}),
            ...(data.goal !== undefined ? { goal: data.goal } : {}),
            ...(data.color !== undefined ? { color: data.color } : {}),
            ...(data.icon !== undefined ? { icon: data.icon } : {}),
            ...(data.isArchived !== undefined ? { isArchived: data.isArchived } : {}),
            updatedAt: new Date(),
        }

        accounts[index] = next
        return clone(next)
    })
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const createAccountForTest = async (currentBalance: number, token = TOKEN_USER_1) => {
    const response = await app.request('/api/v1/accounts', {
        method: 'POST',
        headers: { ...authHeader(token), 'Content-Type': 'application/json' },
        body: JSON.stringify({
            name: 'Reconciliation account',
            currentBalance,
            color: '#3b82f6',
            icon: 'wallet',
        }),
    })
    return (await response.json()) as SuccessBody<SerializedAccount>
}

describe('Accounts API', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        profilesByAuthUserId.clear()
        accounts = []
        accountCounter = 1

        configureSupabaseMock()
        configurePrismaMocks()
    })

    it('GET /api/v1/accounts without token returns 401', async () => {
        const res = await app.request('/api/v1/accounts')
        expect(res.status).toBe(401)
    })

    it('POST /api/v1/accounts without token returns 401', async () => {
        const res = await app.request('/api/v1/accounts', { method: 'POST' })
        expect(res.status).toBe(401)
    })

    it('creating an account validates required fields', async () => {
        const res = await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: '', color: '', icon: '' }),
        })

        expect(res.status).toBe(422)
        const body = (await res.json()) as ErrorBody
        expect(body.error.code).toBe('VALIDATION_ERROR')
    })

    it('creating an account trims the name', async () => {
        const res = await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: '  Checking  ', color: '#3b82f6', icon: 'wallet' }),
        })

        expect(res.status).toBe(201)
        const body = (await res.json()) as SuccessBody<SerializedAccount>
        expect(body.data.name).toBe('Checking')
    })

    it('defaults currentBalance to zero if not provided', async () => {
        const res = await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'My Account', color: '#3b82f6', icon: 'wallet' }),
        })

        expect(res.status).toBe(201)
        const body = (await res.json()) as SuccessBody<SerializedAccount>
        expect(body.data.currentBalance).toBe(0)
        expect(body.data).not.toHaveProperty('type')
    })

    it.each([1250.75, -850.25, 0])(
        'creates an account with currentBalance %s',
        async (currentBalance) => {
            const res = await app.request('/api/v1/accounts', {
                method: 'POST',
                headers: {
                    ...authHeader(TOKEN_USER_1),
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    name: `Balance ${currentBalance}`,
                    currentBalance,
                    color: '#3b82f6',
                    icon: 'wallet',
                }),
            })

            expect(res.status).toBe(201)
            const body = (await res.json()) as SuccessBody<SerializedAccount>
            expect(body.data.currentBalance).toBe(currentBalance)
        },
    )

    it('overwrites currentBalance when supplied and preserves it when omitted', async () => {
        const account = await createAccountForTest(125.75)

        const overwrite = await app.request(`/api/v1/accounts/${account.data.id}`, {
            method: 'PATCH',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ currentBalance: -850.25 }),
        })
        expect(overwrite.status).toBe(200)
        expect(
            ((await overwrite.json()) as SuccessBody<SerializedAccount>).data.currentBalance,
        ).toBe(-850.25)

        const metadataOnly = await app.request(`/api/v1/accounts/${account.data.id}`, {
            method: 'PATCH',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Renamed' }),
        })
        expect(metadataOnly.status).toBe(200)
        expect(
            ((await metadataOnly.json()) as SuccessBody<SerializedAccount>).data.currentBalance,
        ).toBe(-850.25)

        const zero = await app.request(`/api/v1/accounts/${account.data.id}`, {
            method: 'PATCH',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ currentBalance: 0 }),
        })
        expect(((await zero.json()) as SuccessBody<SerializedAccount>).data.currentBalance).toBe(0)
    })

    it('creating a duplicate account for the same user returns 409', async () => {
        await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Checking', color: '#3b82f6', icon: 'wallet' }),
        })

        const res = await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Checking', color: '#ef4444', icon: 'credit-card' }),
        })

        expect(res.status).toBe(409)
        const body = (await res.json()) as ErrorBody
        expect(body.error.code).toBe('CONFLICT')
    })

    it('listing accounts only returns accounts for the authenticated user', async () => {
        await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Checking', color: '#3b82f6', icon: 'wallet' }),
        })

        await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_2),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Savings', color: '#22c55e', icon: 'piggy-bank' }),
        })

        const res = await app.request('/api/v1/accounts', {
            headers: authHeader(TOKEN_USER_1),
        })

        expect(res.status).toBe(200)
        const body = (await res.json()) as SuccessBody<SerializedAccount[]>
        expect(body.data).toHaveLength(1)
        expect(body.data[0]!.name).toBe('Checking')
    })

    it('listing accounts excludes archived accounts by default', async () => {
        const createRes = await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Checking', color: '#3b82f6', icon: 'wallet' }),
        })
        const created = (await createRes.json()) as SuccessBody<SerializedAccount>

        await app.request(`/api/v1/accounts/${created.data.id}`, {
            method: 'DELETE',
            headers: authHeader(TOKEN_USER_1),
        })

        const res = await app.request('/api/v1/accounts', {
            headers: authHeader(TOKEN_USER_1),
        })

        expect(res.status).toBe(200)
        const body = (await res.json()) as SuccessBody<SerializedAccount[]>
        expect(body.data).toHaveLength(0)
    })

    it('includeArchived=true includes archived accounts', async () => {
        const createRes = await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Checking', color: '#3b82f6', icon: 'wallet' }),
        })
        const created = (await createRes.json()) as SuccessBody<SerializedAccount>

        await app.request(`/api/v1/accounts/${created.data.id}`, {
            method: 'DELETE',
            headers: authHeader(TOKEN_USER_1),
        })

        const res = await app.request('/api/v1/accounts?includeArchived=true', {
            headers: authHeader(TOKEN_USER_1),
        })

        expect(res.status).toBe(200)
        const body = (await res.json()) as SuccessBody<SerializedAccount[]>
        expect(body.data).toHaveLength(1)
        expect(body.data[0]!.isArchived).toBe(true)
    })

    it("GET /api/v1/accounts/:id returns 404 for another user's account", async () => {
        const createRes = await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_2),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Savings', color: '#22c55e', icon: 'piggy-bank' }),
        })
        const created = (await createRes.json()) as SuccessBody<SerializedAccount>

        const res = await app.request(`/api/v1/accounts/${created.data.id}`, {
            headers: authHeader(TOKEN_USER_1),
        })

        expect(res.status).toBe(404)
    })

    it("PATCH /api/v1/accounts/:id updates only the authenticated user's account", async () => {
        const createRes = await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Checking', color: '#3b82f6', icon: 'wallet' }),
        })
        const created = (await createRes.json()) as SuccessBody<SerializedAccount>

        const res = await app.request(`/api/v1/accounts/${created.data.id}`, {
            method: 'PATCH',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Main Checking' }),
        })

        expect(res.status).toBe(200)
        const body = (await res.json()) as SuccessBody<SerializedAccount>
        expect(body.data.name).toBe('Main Checking')

        const otherUserRes = await app.request(`/api/v1/accounts/${created.data.id}`, {
            method: 'PATCH',
            headers: {
                ...authHeader(TOKEN_USER_2),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Not Allowed' }),
        })
        expect(otherUserRes.status).toBe(404)
    })

    it('PATCH /api/v1/accounts/:id prevents duplicate account names', async () => {
        await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Checking', color: '#3b82f6', icon: 'wallet' }),
        })

        const createRes = await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Savings', color: '#22c55e', icon: 'piggy-bank' }),
        })
        const created = (await createRes.json()) as SuccessBody<SerializedAccount>

        const res = await app.request(`/api/v1/accounts/${created.data.id}`, {
            method: 'PATCH',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Checking' }),
        })

        expect(res.status).toBe(409)
        const body = (await res.json()) as ErrorBody
        expect(body.error.code).toBe('CONFLICT')
    })

    it('DELETE /api/v1/accounts/:id soft deletes by setting isArchived to true', async () => {
        const createRes = await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Checking', color: '#3b82f6', icon: 'wallet' }),
        })
        const created = (await createRes.json()) as SuccessBody<SerializedAccount>

        const res = await app.request(`/api/v1/accounts/${created.data.id}`, {
            method: 'DELETE',
            headers: authHeader(TOKEN_USER_1),
        })

        expect(res.status).toBe(200)
        const body = (await res.json()) as SuccessBody<SerializedAccount>
        expect(body.data.isArchived).toBe(true)
    })

    it('allows a positive goal on any account', async () => {
        const res = await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                name: 'Checking Goal',
                goal: 100,
                color: '#3b82f6',
                icon: 'wallet',
            }),
        })

        expect(res.status).toBe(201)
        expect(((await res.json()) as SuccessBody<SerializedAccount>).data.goal).toBe(100)
    })

    it('rejects zero and negative goals', async () => {
        for (const goal of [0, -1]) {
            const res = await app.request('/api/v1/accounts', {
                method: 'POST',
                headers: {
                    ...authHeader(TOKEN_USER_1),
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    name: `Invalid goal ${goal}`,
                    goal,
                    color: '#22c55e',
                    icon: 'piggy-bank',
                }),
            })

            expect(res.status).toBe(422)
        }
    })
})
