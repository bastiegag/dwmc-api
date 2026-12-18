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
            findUnique: vi.fn(),
            upsert: vi.fn(),
            create: vi.fn(),
            update: vi.fn(),
            delete: vi.fn(),
        },
        section: { upsert: vi.fn() },
        category: { upsert: vi.fn() },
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
    systemKey: string | null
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
    isSystem: boolean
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
    ;(prisma.section.upsert as any).mockResolvedValue({ id: 'default-other' })
    ;(prisma.category.upsert as any).mockResolvedValue({})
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
    ;(prisma.account.findUnique as any).mockImplementation(async ({ where }: any) => {
        const key = where.userProfileId_systemKey
        const found = accounts.find(
            (account) =>
                account.userProfileId === key.userProfileId && account.systemKey === key.systemKey,
        )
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
            systemKey: data.systemKey ?? null,
            createdAt: now,
            updatedAt: now,
        }

        accounts.push(account)
        return clone(account)
    })
    ;(prisma.account.upsert as any).mockImplementation(async ({ where, create }: any) => {
        const key = where.userProfileId_systemKey
        const existing = accounts.find(
            (account) =>
                account.userProfileId === key.userProfileId && account.systemKey === key.systemKey,
        )
        if (existing) return clone(existing)

        const now = new Date()
        const account: Account = {
            id: `account-${accountCounter++}`,
            userProfileId: create.userProfileId,
            name: create.name,
            currentBalance: create.currentBalance ?? 0,
            goal: create.goal ?? null,
            color: create.color,
            icon: create.icon,
            systemKey: create.systemKey ?? null,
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
            updatedAt: new Date(),
        }

        accounts[index] = next
        return clone(next)
    })
    ;(prisma.account.delete as any).mockImplementation(async ({ where }: any) => {
        const index = accounts.findIndex(
            (account) => account.id === where.id && account.userProfileId === where.userProfileId,
        )
        if (index < 0) throw new Error('Account not found')
        return clone(accounts.splice(index, 1)[0])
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
        expect(body.data.isSystem).toBe(false)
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

    it('provisions an editable default account and exposes only derived system metadata', async () => {
        const list = await app.request('/api/v1/accounts', {
            headers: authHeader(TOKEN_USER_1),
        })
        const listed = (await list.json()) as SuccessBody<SerializedAccount[]>
        const defaultAccount = listed.data.find(({ isSystem }) => isSystem)

        expect(list.status).toBe(200)
        expect(defaultAccount).toMatchObject({
            name: 'Main account',
            currentBalance: 0,
            goal: null,
            color: 'primary',
            icon: 'wallet',
            isSystem: true,
        })
        expect(defaultAccount).not.toHaveProperty('systemKey')

        const update = await app.request(`/api/v1/accounts/${defaultAccount!.id}`, {
            method: 'PATCH',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                name: 'Everyday',
                currentBalance: 125.5,
                goal: 500,
                color: 'success',
                icon: 'bank',
            }),
        })
        const updated = (await update.json()) as SuccessBody<SerializedAccount>
        expect(update.status).toBe(200)
        expect(updated.data).toMatchObject({
            id: defaultAccount!.id,
            name: 'Everyday',
            currentBalance: 125.5,
            goal: 500,
            color: 'success',
            icon: 'bank',
            isSystem: true,
        })
        expect(updated.data).not.toHaveProperty('systemKey')

        const ordinary = await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Main account', color: 'primary', icon: 'wallet' }),
        })
        expect(ordinary.status).toBe(201)
        expect(((await ordinary.json()) as SuccessBody<SerializedAccount>).data.isSystem).toBe(
            false,
        )

        const forbiddenCreate = await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                name: 'Forged default',
                color: 'primary',
                icon: 'wallet',
                isSystem: true,
            }),
        })
        expect(forbiddenCreate.status).toBe(422)

        const forbiddenUpdate = await app.request(`/api/v1/accounts/${defaultAccount!.id}`, {
            method: 'PATCH',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ systemKey: null }),
        })
        expect(forbiddenUpdate.status).toBe(422)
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
        expect(body.data).toHaveLength(2)
        expect(body.data.map(({ name }) => name)).toEqual(['Checking', 'Main account'])
        expect(body.data.find(({ name }) => name === 'Main account')?.isSystem).toBe(true)
    })

    it('rejects the removed includeArchived query parameter', async () => {
        const response = await app.request('/api/v1/accounts?includeArchived=true', {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(response.status).toBe(422)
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

    it('rejects cross-user account updates and deletes without changing state', async () => {
        const createRes = await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                name: 'Checking',
                goal: 250,
                color: '#3b82f6',
                icon: 'wallet',
            }),
        })
        const created = (await createRes.json()) as SuccessBody<SerializedAccount>

        const ownerUpdate = await app.request(`/api/v1/accounts/${created.data.id}`, {
            method: 'PATCH',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Main Checking' }),
        })

        expect(ownerUpdate.status).toBe(200)

        const userOneAccounts = await app.request('/api/v1/accounts', {
            headers: authHeader(TOKEN_USER_1),
        })
        const userOneBody = (await userOneAccounts.json()) as SuccessBody<SerializedAccount[]>
        const defaultAccount = userOneBody.data.find(({ isSystem }) => isSystem)
        if (!defaultAccount) throw new Error('Expected the user default account')

        const userTwoAccountsBefore = await app.request('/api/v1/accounts', {
            headers: authHeader(TOKEN_USER_2),
        })
        const userTwoBodyBefore = (await userTwoAccountsBefore.json()) as SuccessBody<
            SerializedAccount[]
        >
        expect(userTwoBodyBefore.data).toHaveLength(1)
        expect(userTwoBodyBefore.data[0]?.isSystem).toBe(true)

        const accountBefore = await app.request(`/api/v1/accounts/${created.data.id}`, {
            headers: authHeader(TOKEN_USER_1),
        })
        const defaultBefore = await app.request(`/api/v1/accounts/${defaultAccount.id}`, {
            headers: authHeader(TOKEN_USER_1),
        })
        const accountBeforeBody = (await accountBefore.json()) as SuccessBody<SerializedAccount>
        const defaultBeforeBody = (await defaultBefore.json()) as SuccessBody<SerializedAccount>
        const accountsBefore = accounts.map((account) => ({ ...account }))

        const foreignPatch = await app.request(`/api/v1/accounts/${created.data.id}`, {
            method: 'PATCH',
            headers: {
                ...authHeader(TOKEN_USER_2),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                name: 'Unauthorized update',
                currentBalance: 900,
                goal: 1000,
                color: '#22c55e',
                icon: 'bank',
            }),
        })
        expect(foreignPatch.status).toBe(404)
        expect(((await foreignPatch.json()) as ErrorBody).error.code).toBe('NOT_FOUND')

        const foreignDelete = await app.request(`/api/v1/accounts/${created.data.id}`, {
            method: 'DELETE',
            headers: authHeader(TOKEN_USER_2),
        })
        expect(foreignDelete.status).toBe(404)
        expect(((await foreignDelete.json()) as ErrorBody).error.code).toBe('NOT_FOUND')

        const foreignDefaultPatch = await app.request(`/api/v1/accounts/${defaultAccount.id}`, {
            method: 'PATCH',
            headers: {
                ...authHeader(TOKEN_USER_2),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                name: 'Unauthorized default update',
                currentBalance: 900,
                goal: 1000,
                color: '#22c55e',
                icon: 'bank',
            }),
        })
        expect(foreignDefaultPatch.status).toBe(404)

        const foreignDefaultDelete = await app.request(`/api/v1/accounts/${defaultAccount.id}`, {
            method: 'DELETE',
            headers: authHeader(TOKEN_USER_2),
        })
        expect(foreignDefaultDelete.status).toBe(404)

        expect(accounts).toEqual(accountsBefore)

        const accountAfter = await app.request(`/api/v1/accounts/${created.data.id}`, {
            headers: authHeader(TOKEN_USER_1),
        })
        const defaultAfter = await app.request(`/api/v1/accounts/${defaultAccount.id}`, {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(await accountAfter.json()).toEqual({ data: accountBeforeBody.data })
        expect(await defaultAfter.json()).toEqual({ data: defaultBeforeBody.data })

        const userTwoAccountsAfter = await app.request('/api/v1/accounts', {
            headers: authHeader(TOKEN_USER_2),
        })
        expect(await userTwoAccountsAfter.json()).toEqual({ data: userTwoBodyBefore.data })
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

    it('DELETE /api/v1/accounts/:id permanently deletes a zero-balance account', async () => {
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
        expect(body.data.currentBalance).toBe(0)
        expect(accounts.some((account) => account.id === created.data.id)).toBe(false)

        const repeatedDelete = await app.request(`/api/v1/accounts/${created.data.id}`, {
            method: 'DELETE',
            headers: authHeader(TOKEN_USER_1),
        })
        expect(repeatedDelete.status).toBe(404)
    })

    it('rejects deleting an account with a non-zero balance', async () => {
        const createRes = await app.request('/api/v1/accounts', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                name: 'Nonzero',
                currentBalance: -0.01,
                color: 'primary',
                icon: 'wallet',
            }),
        })
        const created = (await createRes.json()) as SuccessBody<SerializedAccount>

        const response = await app.request(`/api/v1/accounts/${created.data.id}`, {
            method: 'DELETE',
            headers: authHeader(TOKEN_USER_1),
        })
        expect(response.status).toBe(409)
        expect(accounts.some((account) => account.id === created.data.id)).toBe(true)
    })

    it('protects the renamed default account from deletion at every balance', async () => {
        const list = await app.request('/api/v1/accounts', {
            headers: authHeader(TOKEN_USER_1),
        })
        const body = (await list.json()) as SuccessBody<SerializedAccount[]>
        const defaultAccount = body.data.find(({ isSystem }) => isSystem)!

        const rename = await app.request(`/api/v1/accounts/${defaultAccount.id}`, {
            method: 'PATCH',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Renamed default' }),
        })
        expect(rename.status).toBe(200)

        for (const currentBalance of [0, 100, -100]) {
            await app.request(`/api/v1/accounts/${defaultAccount.id}`, {
                method: 'PATCH',
                headers: {
                    ...authHeader(TOKEN_USER_1),
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ currentBalance }),
            })
            const response = await app.request(`/api/v1/accounts/${defaultAccount.id}`, {
                method: 'DELETE',
                headers: authHeader(TOKEN_USER_1),
            })
            expect(response.status).toBe(409)
            expect(((await response.json()) as ErrorBody).error).toMatchObject({
                code: 'CONFLICT',
                message: 'The default account cannot be deleted.',
            })
        }
        expect(accounts.some((account) => account.id === defaultAccount.id)).toBe(true)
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
