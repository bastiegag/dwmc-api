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
type BalanceAdjustmentResponse = SuccessBody<{
    adjustment: {
        id: string
        accountId: string
        amount: number
        previousBalance: number
        resultingBalance: number
        note: string | null
        createdAt: string
    } | null
    currentBalance: number
    noOp: boolean
}>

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
        transaction: {
            aggregate: vi.fn(),
            groupBy: vi.fn(),
        },
        accountBalanceAdjustment: {
            create: vi.fn(),
            findMany: vi.fn(),
            count: vi.fn(),
            groupBy: vi.fn(),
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
    type: string
    startingBalance: number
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
    type: string
    startingBalance: number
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
let balanceAdjustments: Array<{
    id: string
    accountId: string
    amount: number
    previousBalance: number
    resultingBalance: number
    note: string | null
    createdAt: Date
}> = []
let accountCounter = 1
let adjustmentCounter = 1
let balanceSums: Record<string, number> = {}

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

        if (where.type !== undefined) {
            result = result.filter((account) => account.type === where.type)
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
            type: data.type ?? 'CHECKING',
            startingBalance: data.startingBalance ?? 0,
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
            ...(data.type !== undefined ? { type: data.type } : {}),
            ...(data.startingBalance !== undefined
                ? { startingBalance: data.startingBalance }
                : {}),
            ...(data.goal !== undefined ? { goal: data.goal } : {}),
            ...(data.color !== undefined ? { color: data.color } : {}),
            ...(data.icon !== undefined ? { icon: data.icon } : {}),
            ...(data.isArchived !== undefined ? { isArchived: data.isArchived } : {}),
            updatedAt: new Date(),
        }

        accounts[index] = next
        return clone(next)
    })
    ;(prisma.transaction.groupBy as any).mockImplementation(async () => {
        const accountId = accounts[0]?.id
        if (!accountId) return []

        return [
            {
                type: 'INCOME',
                accountId,
                fromAccountId: null,
                toAccountId: null,
                _sum: { amount: balanceSums.INCOME ?? 0 },
            },
            {
                type: 'EXPENSE',
                accountId,
                fromAccountId: null,
                toAccountId: null,
                _sum: { amount: balanceSums.EXPENSE ?? 0 },
            },
            {
                type: 'TRANSFER',
                accountId: null,
                fromAccountId: null,
                toAccountId: accountId,
                _sum: { amount: balanceSums.TRANSFER_IN ?? 0 },
            },
            {
                type: 'TRANSFER',
                accountId: null,
                fromAccountId: accountId,
                toAccountId: null,
                _sum: { amount: balanceSums.TRANSFER_OUT ?? 0 },
            },
        ]
    })
    ;(prisma.accountBalanceAdjustment.groupBy as any).mockImplementation(async ({ where }: any) => {
        const accountIds: string[] = where.accountId.in
        const totals = new Map<string, number>()
        for (const adjustment of balanceAdjustments) {
            if (!accountIds.includes(adjustment.accountId)) continue
            totals.set(
                adjustment.accountId,
                (totals.get(adjustment.accountId) ?? 0) + adjustment.amount,
            )
        }
        return [...totals].map(([accountId, amount]) => ({
            accountId,
            _sum: { amount },
        }))
    })
    ;(prisma.accountBalanceAdjustment.create as any).mockImplementation(async ({ data }: any) => {
        const adjustment = {
            id: `adjustment-${adjustmentCounter++}`,
            ...data,
            createdAt: new Date(Date.now() + adjustmentCounter),
        }
        balanceAdjustments.push(adjustment)
        return clone(adjustment)
    })
    ;(prisma.accountBalanceAdjustment.findMany as any).mockImplementation(
        async ({ where, skip, take }: any) =>
            clone(
                balanceAdjustments
                    .filter((adjustment) => adjustment.accountId === where.accountId)
                    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
                    .slice(skip, skip + take),
            ),
    )
    ;(prisma.accountBalanceAdjustment.count as any).mockImplementation(
        async ({ where }: any) =>
            balanceAdjustments.filter((adjustment) => adjustment.accountId === where.accountId)
                .length,
    )
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const createAccountForTest = async (startingBalance: number, token = TOKEN_USER_1) => {
    const response = await app.request('/api/v1/accounts', {
        method: 'POST',
        headers: { ...authHeader(token), 'Content-Type': 'application/json' },
        body: JSON.stringify({
            name: 'Reconciliation account',
            startingBalance,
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
        balanceAdjustments = []
        accountCounter = 1
        adjustmentCounter = 1
        balanceSums = {}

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

    it('creating an account defaults type to CHECKING if not provided', async () => {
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
        expect(body.data.type).toBe('CHECKING')
    })

    it('creating an account defaults startingBalance to 0 if not provided', async () => {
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
        expect(body.data.startingBalance).toBe(0)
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

    it('filtering by type works', async () => {
        await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                name: 'Checking',
                type: 'CHECKING',
                color: '#3b82f6',
                icon: 'wallet',
            }),
        })

        await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                name: 'Visa',
                type: 'CREDIT_CARD',
                color: '#ef4444',
                icon: 'credit-card',
            }),
        })

        const res = await app.request('/api/v1/accounts?type=CREDIT_CARD', {
            headers: authHeader(TOKEN_USER_1),
        })

        expect(res.status).toBe(200)
        const body = (await res.json()) as SuccessBody<SerializedAccount[]>
        expect(body.data).toHaveLength(1)
        expect(body.data[0]!.name).toBe('Visa')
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

    it('currentBalance is returned and equals startingBalance', async () => {
        const res = await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                name: 'Checking',
                startingBalance: 1250.75,
                color: '#3b82f6',
                icon: 'wallet',
            }),
        })

        expect(res.status).toBe(201)
        const body = (await res.json()) as SuccessBody<SerializedAccount>
        expect(body.data.startingBalance).toBe(1250.75)
        expect(body.data.currentBalance).toBe(1250.75)
        expect(body.data.currentBalance).toBe(body.data.startingBalance)
    })

    it('lists multiple accounts with one grouped balance query', async () => {
        await Promise.all(
            ['Checking', 'Savings'].map((name) =>
                app.request('/api/v1/accounts', {
                    method: 'POST',
                    headers: {
                        ...authHeader(TOKEN_USER_1),
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({ name, color: '#3b82f6', icon: 'wallet' }),
                }),
            ),
        )
        vi.mocked(prisma.transaction.groupBy).mockClear()

        const res = await app.request('/api/v1/accounts', {
            headers: authHeader(TOKEN_USER_1),
        })

        expect(res.status).toBe(200)
        expect(((await res.json()) as SuccessBody<SerializedAccount[]>).data).toHaveLength(2)
        expect(prisma.transaction.groupBy).toHaveBeenCalledTimes(1)
    })

    it('calculates currentBalance from starting balance and transaction movements', async () => {
        const createRes = await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                name: 'Checking',
                startingBalance: 100,
                color: '#3b82f6',
                icon: 'wallet',
            }),
        })
        const created = (await createRes.json()) as SuccessBody<SerializedAccount>

        balanceSums = {
            INCOME: 250.25,
            EXPENSE: 80.1,
            TRANSFER_IN: 50,
            TRANSFER_OUT: 20,
        }

        const res = await app.request(`/api/v1/accounts/${created.data.id}`, {
            headers: authHeader(TOKEN_USER_1),
        })

        expect(res.status).toBe(200)
        const body = (await res.json()) as SuccessBody<SerializedAccount>
        expect(body.data.currentBalance).toBeCloseTo(300.15, 10)
    })

    it('calculates fractional cents exactly across negative balances and transfers', async () => {
        const createRes = await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                name: 'Precise Balance',
                startingBalance: -0.1,
                color: '#3b82f6',
                icon: 'wallet',
            }),
        })
        const created = (await createRes.json()) as SuccessBody<SerializedAccount>

        balanceSums = {
            INCOME: 0.2,
            EXPENSE: 0.1,
            TRANSFER_IN: 0.4,
            TRANSFER_OUT: 0.2,
        }

        const res = await app.request(`/api/v1/accounts/${created.data.id}`, {
            headers: authHeader(TOKEN_USER_1),
        })

        expect(res.status).toBe(200)
        const body = (await res.json()) as SuccessBody<SerializedAccount>
        expect(body.data.currentBalance).toBe(0.2)
    })

    it('negative startingBalance is allowed for credit cards or loans', async () => {
        const res = await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                name: 'Credit Card',
                type: 'CREDIT_CARD',
                startingBalance: -850,
                color: '#ef4444',
                icon: 'credit-card',
            }),
        })

        expect(res.status).toBe(201)
        const body = (await res.json()) as SuccessBody<SerializedAccount>
        expect(body.data.startingBalance).toBe(-850)
        expect(body.data.currentBalance).toBe(-850)
    })

    it('accepts a positive goal only for savings accounts', async () => {
        const savingsRes = await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                name: 'Emergency Fund',
                type: 'SAVINGS',
                goal: 10000,
                color: '#22c55e',
                icon: 'piggy-bank',
            }),
        })

        expect(savingsRes.status).toBe(201)
        const savingsBody = (await savingsRes.json()) as SuccessBody<SerializedAccount>
        expect(savingsBody.data.goal).toBe(10000)

        const checkingRes = await app.request('/api/v1/accounts', {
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

        expect(checkingRes.status).toBe(422)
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
                    type: 'SAVINGS',
                    goal,
                    color: '#22c55e',
                    icon: 'piggy-bank',
                }),
            })

            expect(res.status).toBe(422)
        }
    })

    it('reconciles an account with a signed correction without changing startingBalance', async () => {
        const account = await createAccountForTest(1250)
        const response = await app.request(
            `/api/v1/accounts/${account.data.id}/balance-adjustments`,
            {
                method: 'POST',
                headers: {
                    ...authHeader(TOKEN_USER_1),
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ actualBalance: 1230, note: 'Bank statement' }),
            },
        )

        expect(response.status).toBe(201)
        expect(await response.json()).toMatchObject({
            data: {
                adjustment: {
                    accountId: account.data.id,
                    amount: -20,
                    previousBalance: 1250,
                    resultingBalance: 1230,
                    note: 'Bank statement',
                },
                currentBalance: 1230,
                noOp: false,
            },
        })
        expect(balanceAdjustments).toHaveLength(1)

        const accountResponse = await app.request(`/api/v1/accounts/${account.data.id}`, {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(
            ((await accountResponse.json()) as SuccessBody<SerializedAccount>).data,
        ).toMatchObject({
            startingBalance: 1250,
            currentBalance: 1230,
        })
    })

    it('accepts negative balances and preserves exact decimal corrections', async () => {
        const account = await createAccountForTest(-0.1)
        const response = await app.request(
            `/api/v1/accounts/${account.data.id}/balance-adjustments`,
            {
                method: 'POST',
                headers: {
                    ...authHeader(TOKEN_USER_1),
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ actualBalance: -0.35 }),
            },
        )

        expect(response.status).toBe(201)
        expect(((await response.json()) as BalanceAdjustmentResponse).data).toMatchObject({
            adjustment: {
                amount: -0.25,
                previousBalance: -0.1,
                resultingBalance: -0.35,
                note: null,
            },
            currentBalance: -0.35,
        })
    })

    it('treats a zero correction and repeated request as successful no-ops', async () => {
        const account = await createAccountForTest(0)
        const request = () =>
            app.request(`/api/v1/accounts/${account.data.id}/balance-adjustments`, {
                method: 'POST',
                headers: {
                    ...authHeader(TOKEN_USER_1),
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ actualBalance: 0 }),
            })

        const first = await request()
        const retry = await request()
        expect(first.status).toBe(200)
        expect(retry.status).toBe(200)
        expect(((await retry.json()) as BalanceAdjustmentResponse).data).toMatchObject({
            adjustment: null,
            currentBalance: 0,
            noOp: true,
        })
        expect(balanceAdjustments).toHaveLength(0)
    })

    it('validates the calculated correction and rejects unauthorized or archived accounts', async () => {
        const account = await createAccountForTest(9_999_999_999.99)
        const tooLarge = await app.request(
            `/api/v1/accounts/${account.data.id}/balance-adjustments`,
            {
                method: 'POST',
                headers: {
                    ...authHeader(TOKEN_USER_1),
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ actualBalance: -9_999_999_999.99 }),
            },
        )
        expect(tooLarge.status).toBe(422)

        const unauthorizedAccount = await createAccountForTest(10, TOKEN_USER_2)
        const unauthorized = await app.request(
            `/api/v1/accounts/${unauthorizedAccount.data.id}/balance-adjustments`,
            {
                method: 'POST',
                headers: {
                    ...authHeader(TOKEN_USER_1),
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ actualBalance: 0 }),
            },
        )
        expect(unauthorized.status).toBe(404)

        await app.request(`/api/v1/accounts/${account.data.id}`, {
            method: 'DELETE',
            headers: authHeader(TOKEN_USER_1),
        })
        const archived = await app.request(
            `/api/v1/accounts/${account.data.id}/balance-adjustments`,
            {
                method: 'POST',
                headers: {
                    ...authHeader(TOKEN_USER_1),
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ actualBalance: 1 }),
            },
        )
        expect(archived.status).toBe(422)
        expect(balanceAdjustments).toHaveLength(0)
    })

    it('returns adjustment history in reverse chronology with offset pagination', async () => {
        const account = await createAccountForTest(100)
        for (const actualBalance of [110, 125, 120]) {
            await app.request(`/api/v1/accounts/${account.data.id}/balance-adjustments`, {
                method: 'POST',
                headers: {
                    ...authHeader(TOKEN_USER_1),
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ actualBalance }),
            })
        }

        const response = await app.request(
            `/api/v1/accounts/${account.data.id}/balance-adjustments?page=2&pageSize=2`,
            { headers: authHeader(TOKEN_USER_1) },
        )
        expect(response.status).toBe(200)
        expect(await response.json()).toMatchObject({
            data: [{ resultingBalance: 110 }],
            meta: { page: 2, pageSize: 2, total: 3, totalPages: 2 },
        })
    })
})
