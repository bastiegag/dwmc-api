/* eslint-disable @typescript-eslint/no-explicit-any */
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
type MetaBody<T> = {
    data: T
    meta: { page: number; pageSize: number; total: number; totalPages: number }
}
// ErrorBody type removed — tests use inline assertions or cast responses to `any`.

vi.mock('../lib/supabase.js', () => ({
    supabase: {
        auth: { getUser: vi.fn() },
    },
}))

vi.mock('../db/prisma.js', () => ({
    prisma: {
        $queryRaw: vi.fn(),
        $transaction: vi.fn(),
        userProfile: { upsert: vi.fn() },
        section: { upsert: vi.fn() },
        account: {
            upsert: vi.fn(),
            findFirst: vi.fn(),
            findUnique: vi.fn(),
            findMany: vi.fn(),
            update: vi.fn(),
        },
        category: { upsert: vi.fn(), findFirst: vi.fn() },
        transaction: {
            findMany: vi.fn(),
            findFirst: vi.fn(),
            create: vi.fn(),
            update: vi.fn(),
            delete: vi.fn(),
            count: vi.fn(),
            aggregate: vi.fn(),
            groupBy: vi.fn(),
        },
    },
}))

const TOKEN_USER_1 = TEST_AUTH_USER_1.token
const TOKEN_USER_2 = TEST_AUTH_USER_2.token

const profilesByAuthUserId = new Map<string, any>()
let accounts: any[] = []
let categories: any[] = []
let transactions: any[] = []
let txCounter = 1
let accountCounter = 1
// categoryCounter not used in these tests

const configureSupabaseMock = () => {
    ;(supabase.auth.getUser as any).mockImplementation(
        createSupabaseGetUserMock(undefined, 'Invalid'),
    )
}

const expectTransactionListEnvelope = (body: MetaBody<any[]>) => {
    expect(Object.keys(body).sort()).toEqual(['data', 'meta'])
    expect(body.meta).toEqual(
        expect.objectContaining({
            page: expect.any(Number),
            pageSize: expect.any(Number),
            total: expect.any(Number),
            totalPages: expect.any(Number),
        }),
    )
}

const configurePrismaMocks = () => {
    ;(prisma.$transaction as any).mockImplementation(async (operation: any) => operation(prisma))
    ;(prisma.$queryRaw as any).mockResolvedValue([])
    ;(prisma.section.upsert as any).mockResolvedValue({ id: 'default-other' })
    ;(prisma.category.upsert as any).mockResolvedValue({})
    ;(prisma.account.findUnique as any).mockResolvedValue(null)
    ;(prisma.account.findMany as any).mockResolvedValue([])
    ;(prisma.account.upsert as any).mockResolvedValue({})
    ;(prisma.userProfile.upsert as any).mockImplementation(
        async ({ where, create, update }: any) => {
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
            const profile = {
                id: `profile-${where.authUserId}`,
                authUserId: create.authUserId,
                email: create.email ?? null,
                createdAt: new Date(),
                updatedAt: new Date(),
            }
            profilesByAuthUserId.set(where.authUserId, profile)
            return clone(profile)
        },
    )
    ;(prisma.account.findFirst as any).mockImplementation(async ({ where }: any) => {
        return clone(
            accounts.find((a) => a.id === where.id && a.userProfileId === where.userProfileId) ??
                null,
        )
    })
    ;(prisma.account.update as any).mockImplementation(async ({ where, data }: any) => {
        const index = accounts.findIndex(
            (account) => account.id === where.id && account.userProfileId === where.userProfileId,
        )
        if (index < 0) throw new Error('Account not found')
        const current = accounts[index]
        const balanceUpdate = data.currentBalance
        let currentBalance = Number(current.currentBalance ?? 0)
        if (typeof balanceUpdate === 'number') currentBalance = balanceUpdate
        else if (balanceUpdate?.increment !== undefined) {
            currentBalance += Number(balanceUpdate.increment)
        } else if (balanceUpdate?.decrement !== undefined) {
            currentBalance -= Number(balanceUpdate.decrement)
        }
        const next = { ...current, currentBalance }
        accounts[index] = next
        return clone(next)
    })
    ;(prisma.category.findFirst as any).mockImplementation(async ({ where }: any) => {
        if (where.systemKey === 'UNCATEGORIZED') {
            return clone({
                id: `default-uncategorized-${where.userProfileId}`,
                userProfileId: where.userProfileId,
                sectionId: 'default-other',
                name: 'Uncategorized',
                icon: 'coins',
                systemKey: 'UNCATEGORIZED',
            })
        }
        return clone(
            categories.find((c) => c.id === where.id && c.userProfileId === where.userProfileId) ??
                null,
        )
    })
    const filterTransactions = (where: any) =>
        transactions.filter((transaction) => {
            if (transaction.userProfileId !== where.userProfileId) return false
            if (where.type && transaction.type !== where.type) return false
            if (where.accountId && transaction.accountId !== where.accountId) return false
            if (where.categoryId && transaction.categoryId !== where.categoryId) return false
            if (where.fromAccountId && transaction.fromAccountId !== where.fromAccountId)
                return false
            if (where.toAccountId && transaction.toAccountId !== where.toAccountId) return false
            if (where.date?.gte && new Date(transaction.date) < new Date(where.date.gte))
                return false
            if (where.date?.lte && new Date(transaction.date) > new Date(where.date.lte))
                return false
            if (
                where.OR &&
                !where.OR.some(
                    (condition: any) =>
                        (condition.merchant?.contains &&
                            transaction.merchant
                                ?.toLocaleLowerCase()
                                .includes(condition.merchant.contains.toLocaleLowerCase())) ||
                        (condition.note?.contains &&
                            transaction.note
                                ?.toLocaleLowerCase()
                                .includes(condition.note.contains.toLocaleLowerCase())),
                )
            ) {
                return false
            }
            return true
        })

    ;(prisma.transaction.findMany as any).mockImplementation(
        async ({ where, skip, take, select }: any) => {
            let result = filterTransactions(where)
            if (select) {
                return result.map((transaction) => {
                    const category = categories.find(
                        (item) =>
                            item.id === transaction.categoryId &&
                            item.userProfileId === transaction.userProfileId,
                    )
                    return {
                        type: transaction.type,
                        amount: transaction.amount,
                        date: new Date(transaction.date),
                        categoryId: transaction.categoryId ?? null,
                        category: category
                            ? {
                                  id: category.id,
                                  name: category.name,
                                  icon: category.icon,
                                  section: category.section ?? null,
                              }
                            : null,
                    }
                })
            }
            // naive ordering by date desc
            result = result.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
            if (skip) result = result.slice(skip)
            if (take) result = result.slice(0, take)
            return clone(result)
        },
    )
    ;(prisma.transaction.count as any).mockImplementation(async ({ where }: any) => {
        return filterTransactions(where).length
    })
    ;(prisma.transaction.findFirst as any).mockImplementation(async ({ where }: any) => {
        return clone(
            transactions.find(
                (t) => t.id === where.id && t.userProfileId === where.userProfileId,
            ) ?? null,
        )
    })
    ;(prisma.transaction.create as any).mockImplementation(async ({ data }: any) => {
        const now = new Date()
        const tx = {
            id: `tx-${txCounter++}`,
            userProfileId: data.userProfileId,
            type: data.type,
            amount: data.amount,
            date: data.date,
            merchant: data.merchant,
            note: data.note,
            accountId: data.accountId ?? null,
            fromAccountId: data.fromAccountId ?? null,
            toAccountId: data.toAccountId ?? null,
            categoryId: data.categoryId ?? null,
            createdAt: now,
            updatedAt: now,
            account: data.accountId
                ? { id: data.accountId, name: 'acct', color: '#000', icon: 'icon' }
                : null,
            fromAccount: data.fromAccountId
                ? { id: data.fromAccountId, name: 'from', color: '#000', icon: 'icon' }
                : null,
            toAccount: data.toAccountId
                ? { id: data.toAccountId, name: 'to', color: '#000', icon: 'icon' }
                : null,
            category: data.categoryId
                ? { id: data.categoryId, name: 'cat', icon: 'i', sectionId: 's1' }
                : null,
        }
        transactions.push(tx)
        return clone(tx)
    })
    ;(prisma.transaction.update as any).mockImplementation(async ({ where, data }: any) => {
        const idx = transactions.findIndex(
            (t) => t.id === where.id && t.userProfileId === where.userProfileId,
        )
        if (idx < 0) throw new Error('Not found')
        const current = transactions[idx]
        const next = { ...current, ...(data as any), updatedAt: new Date() }
        transactions[idx] = next
        return clone(next)
    })
    ;(prisma.transaction.delete as any).mockImplementation(async ({ where }: any) => {
        const index = transactions.findIndex(
            (transaction) =>
                transaction.id === where.id && transaction.userProfileId === where.userProfileId,
        )
        if (index < 0) throw new Error('Not found')
        return clone(transactions.splice(index, 1)[0])
    })
    ;(prisma.transaction.aggregate as any).mockImplementation(async ({ _sum, where }: any) => {
        const list = transactions.filter((t) => t.userProfileId === where.userProfileId)
        let filtered = list
        if (where.type) filtered = filtered.filter((t) => t.type === where.type)
        if (where.accountId) filtered = filtered.filter((t) => t.accountId === where.accountId)
        if (where.toAccountId)
            filtered = filtered.filter((t) => t.toAccountId === where.toAccountId)
        if (where.fromAccountId)
            filtered = filtered.filter((t) => t.fromAccountId === where.fromAccountId)
        const sum = filtered.reduce((s, t) => s + Number(t.amount), 0)
        return { _sum: { amount: sum } }
    })
    ;(prisma.transaction.groupBy as any).mockImplementation(async ({ where }: any) => {
        const filtered = transactions.filter((t) => {
            if (t.userProfileId !== where.userProfileId) return false
            return where.OR?.some(
                (condition: any) =>
                    (condition.accountId?.in && condition.accountId.in.includes(t.accountId)) ||
                    (condition.fromAccountId?.in &&
                        condition.fromAccountId.in.includes(t.fromAccountId)) ||
                    (condition.toAccountId?.in && condition.toAccountId.in.includes(t.toAccountId)),
            )
        })
        const grouped = new Map<string, any>()
        for (const t of filtered) {
            const key = [t.type, t.accountId, t.fromAccountId, t.toAccountId].join('|')
            const existing = grouped.get(key)
            if (existing) {
                existing._sum.amount += Number(t.amount)
                continue
            }
            grouped.set(key, {
                type: t.type,
                accountId: t.accountId ?? null,
                fromAccountId: t.fromAccountId ?? null,
                toAccountId: t.toAccountId ?? null,
                _sum: { amount: Number(t.amount) },
            })
        }
        return [...grouped.values()]
    })
}

describe('Transactions API', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        profilesByAuthUserId.clear()
        accounts = []
        categories = []
        transactions = []
        txCounter = 1
        accountCounter = 1
        // no-op for category counter

        configureSupabaseMock()
        configurePrismaMocks()
    })

    it('GET /api/v1/transactions without token returns 401', async () => {
        const res = await app.request('/api/v1/transactions')
        expect(res.status).toBe(401)
    })

    it('POST /api/v1/transactions without token returns 401', async () => {
        const res = await app.request('/api/v1/transactions', { method: 'POST' })
        expect(res.status).toBe(401)
    })

    it('Creating INCOME requires accountId', async () => {
        const res = await app.request('/api/v1/transactions', {
            method: 'POST',
            headers: { ...authHeader(TOKEN_USER_1), 'Content-Type': 'application/json' },
            body: JSON.stringify({ type: 'INCOME', amount: 10, date: '2026-06-01' }),
        })
        expect(res.status).toBe(422)
    })

    it('Creating TRANSFER rejects same from/to', async () => {
        const res = await app.request('/api/v1/transactions', {
            method: 'POST',
            headers: { ...authHeader(TOKEN_USER_1), 'Content-Type': 'application/json' },
            body: JSON.stringify({
                type: 'TRANSFER',
                amount: 10,
                date: '2026-06-01',
                fromAccountId: 'a1',
                toAccountId: 'a1',
            }),
        })
        expect(res.status).toBe(422)
    })

    it('rejects unsupported adjustment transaction types', async () => {
        // create account for user
        const profileRes = await app.request('/api/v1/auth/me', {
            headers: authHeader(TOKEN_USER_1),
        })
        await profileRes.json()
        // add account to in-memory store
        const acc = {
            id: `account-${accountCounter++}`,
            userProfileId: `profile-auth-user-1`,
            name: 'A',
            currentBalance: 0,
            goal: null,
            color: '#000',
            icon: 'i',
            systemKey: 'DEFAULT',
        }
        accounts.push(acc)

        const res = await app.request('/api/v1/transactions', {
            method: 'POST',
            headers: { ...authHeader(TOKEN_USER_1), 'Content-Type': 'application/json' },
            body: JSON.stringify({
                type: 'ADJUSTMENT',
                amount: -5,
                date: '2026-06-02',
                accountId: acc.id,
            }),
        })

        expect(res.status).toBe(422)
    })

    it('Creating transaction validates account ownership', async () => {
        // Create an account for user2
        const a = {
            id: 'acct-u2',
            userProfileId: 'profile-auth-user-2',
            name: 'X',
            currentBalance: 0,
            goal: null,
            color: '#000',
            icon: 'i',
        }
        accounts.push(a)

        const res = await app.request('/api/v1/transactions', {
            method: 'POST',
            headers: { ...authHeader(TOKEN_USER_1), 'Content-Type': 'application/json' },
            body: JSON.stringify({
                type: 'INCOME',
                amount: 10,
                date: '2026-06-01',
                accountId: a.id,
            }),
        })

        expect(res.status).toBe(404)
    })

    it('rejects cross-user transaction updates and deletes without financial side effects', async () => {
        accounts.push(
            {
                id: 'user-one-checking',
                userProfileId: 'profile-auth-user-1',
                name: 'User one checking',
                currentBalance: 420,
                goal: 600,
                color: '#000',
                icon: 'wallet',
            },
            {
                id: 'user-one-savings',
                userProfileId: 'profile-auth-user-1',
                name: 'User one savings',
                currentBalance: 800,
                goal: null,
                color: '#000',
                icon: 'bank',
            },
            {
                id: 'user-two-checking',
                userProfileId: 'profile-auth-user-2',
                name: 'User two checking',
                currentBalance: 310,
                goal: null,
                color: '#000',
                icon: 'wallet',
            },
            {
                id: 'user-two-savings',
                userProfileId: 'profile-auth-user-2',
                name: 'User two savings',
                currentBalance: 510,
                goal: null,
                color: '#000',
                icon: 'bank',
            },
        )
        categories.push(
            {
                id: 'user-one-food',
                userProfileId: 'profile-auth-user-1',
                sectionId: 'user-one-section',
                name: 'User one food',
                icon: 'food',
                systemKey: null,
            },
            {
                id: 'user-two-food',
                userProfileId: 'profile-auth-user-2',
                sectionId: 'user-two-section',
                name: 'User two food',
                icon: 'food',
                systemKey: null,
            },
        )
        transactions.push(
            {
                id: 'user-one-income',
                userProfileId: 'profile-auth-user-1',
                type: 'INCOME',
                amount: 125,
                date: '2026-06-01',
                accountId: 'user-one-checking',
                categoryId: 'user-one-food',
                createdAt: new Date(),
                updatedAt: new Date(),
            },
            {
                id: 'user-one-expense',
                userProfileId: 'profile-auth-user-1',
                type: 'EXPENSE',
                amount: 45,
                date: '2026-06-02',
                accountId: 'user-one-checking',
                categoryId: 'user-one-food',
                createdAt: new Date(),
                updatedAt: new Date(),
            },
            {
                id: 'user-one-transfer',
                userProfileId: 'profile-auth-user-1',
                type: 'TRANSFER',
                amount: 30,
                date: '2026-06-03',
                accountId: null,
                fromAccountId: 'user-one-checking',
                toAccountId: 'user-one-savings',
                categoryId: null,
                createdAt: new Date(),
                updatedAt: new Date(),
            },
        )
        const accountsBefore = accounts.map((account) => ({ ...account }))
        const transactionsBefore = transactions.map((transaction) => ({ ...transaction }))

        const mutationAttempts = [
            {
                id: 'user-one-income',
                body: {
                    amount: 999,
                    accountId: 'user-two-checking',
                    categoryId: 'user-two-food',
                },
            },
            {
                id: 'user-one-expense',
                body: {
                    amount: 999,
                    accountId: 'user-two-checking',
                    categoryId: 'user-two-food',
                },
            },
            {
                id: 'user-one-transfer',
                body: {
                    amount: 999,
                    fromAccountId: 'user-two-checking',
                    toAccountId: 'user-two-savings',
                },
            },
        ]

        for (const { id, body } of mutationAttempts) {
            const update = await app.request(`/api/v1/transactions/${id}`, {
                method: 'PATCH',
                headers: { ...authHeader(TOKEN_USER_2), 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            })
            expect(update.status).toBe(404)
            expect(await update.json()).toMatchObject({ error: { code: 'NOT_FOUND' } })

            const deletion = await app.request(`/api/v1/transactions/${id}`, {
                method: 'DELETE',
                headers: authHeader(TOKEN_USER_2),
            })
            expect(deletion.status).toBe(404)
            expect(await deletion.json()).toMatchObject({ error: { code: 'NOT_FOUND' } })
        }

        expect(transactions).toEqual(transactionsBefore)
        expect(accounts).toEqual(accountsBefore)

        for (const { id, amount } of [
            { id: 'user-one-income', amount: 125 },
            { id: 'user-one-expense', amount: 45 },
            { id: 'user-one-transfer', amount: 30 },
        ]) {
            const ownerRead = await app.request(`/api/v1/transactions/${id}`, {
                headers: authHeader(TOKEN_USER_1),
            })
            expect(ownerRead.status).toBe(200)
            expect(await ownerRead.json()).toMatchObject({ data: { id, amount } })
        }

        const ownerChecking = await app.request('/api/v1/accounts/user-one-checking', {
            headers: authHeader(TOKEN_USER_1),
        })
        const ownerSavings = await app.request('/api/v1/accounts/user-one-savings', {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(await ownerChecking.json()).toMatchObject({ data: { currentBalance: 420 } })
        expect(await ownerSavings.json()).toMatchObject({ data: { currentBalance: 800 } })
    })

    it('rejects cross-user related transaction identifiers without persisting financial effects', async () => {
        accounts.push(
            {
                id: 'related-user-one-checking',
                userProfileId: 'profile-auth-user-1',
                name: 'User one checking',
                currentBalance: 250,
                goal: null,
                color: '#000',
                icon: 'wallet',
            },
            {
                id: 'related-user-one-savings',
                userProfileId: 'profile-auth-user-1',
                name: 'User one savings',
                currentBalance: 350,
                goal: null,
                color: '#000',
                icon: 'bank',
            },
            {
                id: 'related-user-two-checking',
                userProfileId: 'profile-auth-user-2',
                name: 'User two checking',
                currentBalance: 450,
                goal: null,
                color: '#000',
                icon: 'wallet',
            },
            {
                id: 'related-user-two-savings',
                userProfileId: 'profile-auth-user-2',
                name: 'User two savings',
                currentBalance: 550,
                goal: null,
                color: '#000',
                icon: 'bank',
            },
        )
        categories.push(
            {
                id: 'related-user-one-category',
                userProfileId: 'profile-auth-user-1',
                sectionId: 'user-one-section',
                name: 'User one category',
                icon: 'food',
                systemKey: null,
            },
            {
                id: 'related-user-two-category',
                userProfileId: 'profile-auth-user-2',
                sectionId: 'user-two-section',
                name: 'User two category',
                icon: 'food',
                systemKey: null,
            },
        )
        transactions.push(
            {
                id: 'related-expense',
                userProfileId: 'profile-auth-user-1',
                type: 'EXPENSE',
                amount: 25,
                date: '2026-06-01',
                accountId: 'related-user-one-checking',
                categoryId: 'related-user-one-category',
                createdAt: new Date(),
                updatedAt: new Date(),
            },
            {
                id: 'related-transfer',
                userProfileId: 'profile-auth-user-1',
                type: 'TRANSFER',
                amount: 40,
                date: '2026-06-02',
                accountId: null,
                fromAccountId: 'related-user-one-checking',
                toAccountId: 'related-user-one-savings',
                categoryId: null,
                createdAt: new Date(),
                updatedAt: new Date(),
            },
        )
        const accountsBefore = accounts.map((account) => ({ ...account }))
        const transactionsBefore = transactions.map((transaction) => ({ ...transaction }))

        const updateAttempts = [
            {
                id: 'related-expense',
                body: { accountId: 'related-user-two-checking' },
            },
            {
                id: 'related-expense',
                body: { categoryId: 'related-user-two-category' },
            },
            {
                id: 'related-transfer',
                body: {
                    fromAccountId: 'related-user-two-checking',
                    toAccountId: 'related-user-two-savings',
                },
            },
        ]

        for (const { id, body } of updateAttempts) {
            const response = await app.request(`/api/v1/transactions/${id}`, {
                method: 'PATCH',
                headers: { ...authHeader(TOKEN_USER_1), 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            })
            expect(response.status).toBe(404)
            expect(await response.json()).toMatchObject({ error: { code: 'NOT_FOUND' } })
        }

        const foreignCategoryCreate = await app.request('/api/v1/transactions', {
            method: 'POST',
            headers: { ...authHeader(TOKEN_USER_1), 'Content-Type': 'application/json' },
            body: JSON.stringify({
                type: 'EXPENSE',
                amount: 12,
                date: '2026-06-03',
                accountId: 'related-user-one-checking',
                categoryId: 'related-user-two-category',
            }),
        })
        expect(foreignCategoryCreate.status).toBe(404)
        expect(await foreignCategoryCreate.json()).toMatchObject({
            error: { code: 'NOT_FOUND' },
        })

        const foreignTransferCreate = await app.request('/api/v1/transactions', {
            method: 'POST',
            headers: { ...authHeader(TOKEN_USER_1), 'Content-Type': 'application/json' },
            body: JSON.stringify({
                type: 'TRANSFER',
                amount: 12,
                date: '2026-06-03',
                fromAccountId: 'related-user-one-checking',
                toAccountId: 'related-user-two-savings',
            }),
        })
        expect(foreignTransferCreate.status).toBe(404)
        expect(await foreignTransferCreate.json()).toMatchObject({
            error: { code: 'NOT_FOUND' },
        })

        expect(transactions).toEqual(transactionsBefore)
        expect(accounts).toEqual(accountsBefore)

        const ownerExpense = await app.request('/api/v1/transactions/related-expense', {
            headers: authHeader(TOKEN_USER_1),
        })
        const ownerTransfer = await app.request('/api/v1/transactions/related-transfer', {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(await ownerExpense.json()).toMatchObject({
            data: {
                id: 'related-expense',
                accountId: 'related-user-one-checking',
                categoryId: 'related-user-one-category',
            },
        })
        expect(await ownerTransfer.json()).toMatchObject({
            data: {
                id: 'related-transfer',
                fromAccountId: 'related-user-one-checking',
                toAccountId: 'related-user-one-savings',
            },
        })
    })

    it('assigns Uncategorized when creating income or expense without a category', async () => {
        accounts.push({
            id: 'default-category-account',
            userProfileId: 'profile-auth-user-1',
            name: 'Default category account',
            currentBalance: 0,
            goal: null,
            color: '#000',
            icon: 'i',
        })

        for (const type of ['INCOME', 'EXPENSE'] as const) {
            const response = await app.request('/api/v1/transactions', {
                method: 'POST',
                headers: { ...authHeader(TOKEN_USER_1), 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    type,
                    amount: 10,
                    date: '2026-06-01',
                    accountId: 'default-category-account',
                }),
            })

            expect(response.status).toBe(201)
            const body = (await response.json()) as SuccessBody<any>
            expect(body.data.categoryId).toBe('default-uncategorized-profile-auth-user-1')
        }
    })

    it('respects explicit null and valid categories when creating transactions', async () => {
        accounts.push({
            id: 'category-account',
            userProfileId: 'profile-auth-user-1',
            name: 'Category account',
            currentBalance: 0,
            goal: null,
            color: '#000',
            icon: 'i',
        })
        categories.push({
            id: 'groceries',
            userProfileId: 'profile-auth-user-1',
            sectionId: 'section-1',
            name: 'Groceries',
            icon: 'g',
            systemKey: null,
        })

        const explicitNull = await app.request('/api/v1/transactions', {
            method: 'POST',
            headers: { ...authHeader(TOKEN_USER_1), 'Content-Type': 'application/json' },
            body: JSON.stringify({
                type: 'EXPENSE',
                amount: 10,
                date: '2026-06-01',
                accountId: 'category-account',
                categoryId: null,
            }),
        })
        const selected = await app.request('/api/v1/transactions', {
            method: 'POST',
            headers: { ...authHeader(TOKEN_USER_1), 'Content-Type': 'application/json' },
            body: JSON.stringify({
                type: 'EXPENSE',
                amount: 12,
                date: '2026-06-01',
                accountId: 'category-account',
                categoryId: 'groceries',
            }),
        })

        expect(explicitNull.status).toBe(201)
        expect(selected.status).toBe(201)
        expect(((await explicitNull.json()) as SuccessBody<any>).data.categoryId).toBe(
            'default-uncategorized-profile-auth-user-1',
        )
        expect(((await selected.json()) as SuccessBody<any>).data.categoryId).toBe('groceries')
    })

    it('rejects invalid and unauthorized category IDs without defaulting', async () => {
        accounts.push({
            id: 'category-ownership-account',
            userProfileId: 'profile-auth-user-1',
            name: 'Category ownership account',
            currentBalance: 0,
            goal: null,
            color: '#000',
            icon: 'i',
        })
        categories.push({
            id: 'other-user-category',
            userProfileId: 'profile-auth-user-2',
            sectionId: 'section-2',
            name: 'Other user category',
            icon: 'g',
            systemKey: null,
        })

        for (const categoryId of ['missing-category', 'other-user-category']) {
            const response = await app.request('/api/v1/transactions', {
                method: 'POST',
                headers: { ...authHeader(TOKEN_USER_1), 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    type: 'EXPENSE',
                    amount: 10,
                    date: '2026-06-01',
                    accountId: 'category-ownership-account',
                    categoryId,
                }),
            })
            expect(response.status).toBe(404)
        }
    })

    it('normalizes transaction categories while updating types and explicit nulls', async () => {
        accounts.push(
            {
                id: 'update-account',
                userProfileId: 'profile-auth-user-1',
                name: 'Update account',
                currentBalance: 0,
                goal: null,
                color: '#000',
                icon: 'i',
            },
            {
                id: 'transfer-from',
                userProfileId: 'profile-auth-user-1',
                name: 'Transfer from',
                currentBalance: 0,
                goal: null,
                color: '#000',
                icon: 'i',
            },
            {
                id: 'transfer-to',
                userProfileId: 'profile-auth-user-1',
                name: 'Transfer to',
                currentBalance: 0,
                goal: null,
                color: '#000',
                icon: 'i',
            },
        )
        transactions.push({
            id: 'legacy-expense',
            userProfileId: 'profile-auth-user-1',
            type: 'EXPENSE',
            amount: 10,
            date: '2026-06-01',
            accountId: 'update-account',
            categoryId: null,
            createdAt: new Date(),
            updatedAt: new Date(),
        })
        transactions.push({
            id: 'transfer-category',
            userProfileId: 'profile-auth-user-1',
            type: 'TRANSFER',
            amount: 10,
            date: '2026-06-01',
            accountId: null,
            fromAccountId: 'transfer-from',
            toAccountId: 'transfer-to',
            categoryId: null,
            createdAt: new Date(),
            updatedAt: new Date(),
        })

        const preserved = await app.request('/api/v1/transactions/legacy-expense', {
            method: 'PATCH',
            headers: { ...authHeader(TOKEN_USER_1), 'Content-Type': 'application/json' },
            body: JSON.stringify({ note: 'normalized' }),
        })
        const toTransfer = await app.request('/api/v1/transactions/legacy-expense', {
            method: 'PATCH',
            headers: { ...authHeader(TOKEN_USER_1), 'Content-Type': 'application/json' },
            body: JSON.stringify({
                type: 'TRANSFER',
                fromAccountId: 'transfer-from',
                toAccountId: 'transfer-to',
            }),
        })
        const toExpense = await app.request('/api/v1/transactions/transfer-category', {
            method: 'PATCH',
            headers: { ...authHeader(TOKEN_USER_1), 'Content-Type': 'application/json' },
            body: JSON.stringify({ type: 'EXPENSE', accountId: 'update-account' }),
        })

        expect(preserved.status).toBe(200)
        expect(((await preserved.json()) as SuccessBody<any>).data.categoryId).toBe(
            'default-uncategorized-profile-auth-user-1',
        )
        expect(toTransfer.status).toBe(200)
        expect(((await toTransfer.json()) as SuccessBody<any>).data.categoryId).toBeNull()
        expect(toExpense.status).toBe(200)
        expect(((await toExpense.json()) as SuccessBody<any>).data.categoryId).toBe(
            'default-uncategorized-profile-auth-user-1',
        )
    })

    it('filters income and expense transactions by the Uncategorized category', async () => {
        categories.push({
            id: 'default-uncategorized-profile-auth-user-1',
            userProfileId: 'profile-auth-user-1',
            sectionId: 'default-other',
            name: 'Uncategorized',
            icon: 'coins',
            systemKey: 'UNCATEGORIZED',
        })
        transactions.push(
            {
                id: 'uncategorized-expense',
                userProfileId: 'profile-auth-user-1',
                type: 'EXPENSE',
                amount: 10,
                date: '2026-06-01',
                accountId: 'account-1',
                categoryId: 'default-uncategorized-profile-auth-user-1',
                createdAt: new Date(),
                updatedAt: new Date(),
            },
            {
                id: 'uncategorized-transfer',
                userProfileId: 'profile-auth-user-1',
                type: 'TRANSFER',
                amount: 10,
                date: '2026-06-01',
                fromAccountId: 'account-1',
                toAccountId: 'account-2',
                categoryId: null,
                createdAt: new Date(),
                updatedAt: new Date(),
            },
        )

        const response = await app.request(
            '/api/v1/transactions?categoryId=default-uncategorized-profile-auth-user-1',
            { headers: authHeader(TOKEN_USER_1) },
        )

        expect(response.status).toBe(200)
        expect(((await response.json()) as MetaBody<any[]>).meta.total).toBe(1)
    })

    it('rejects the removed transaction archive payload field', async () => {
        const res = await app.request('/api/v1/transactions/missing', {
            method: 'PATCH',
            headers: { ...authHeader(TOKEN_USER_1), 'Content-Type': 'application/json' },
            body: JSON.stringify({ isArchived: true }),
        })

        expect(res.status).toBe(422)
    })

    it('Updating a transfer to an account transaction requires an account', async () => {
        transactions.push({
            id: 'transfer-to-expense',
            userProfileId: 'profile-auth-user-1',
            type: 'TRANSFER',
            amount: 10,
            date: '2026-06-01',
            fromAccountId: 'from-account',
            toAccountId: 'to-account',
            accountId: null,
            categoryId: null,
            createdAt: new Date(),
            updatedAt: new Date(),
        })

        const res = await app.request('/api/v1/transactions/transfer-to-expense', {
            method: 'PATCH',
            headers: { ...authHeader(TOKEN_USER_1), 'Content-Type': 'application/json' },
            body: JSON.stringify({ type: 'EXPENSE' }),
        })

        expect(res.status).toBe(422)
    })

    it('Updates an expense amount and recalculates the account balance', async () => {
        accounts.push({
            id: 'balance-account',
            userProfileId: 'profile-auth-user-1',
            name: 'Balance account',
            currentBalance: 80,
            goal: null,
            color: '#000',
            icon: 'i',
        })
        transactions.push({
            id: 'amount-edit',
            userProfileId: 'profile-auth-user-1',
            type: 'EXPENSE',
            amount: 20,
            date: '2026-06-01',
            accountId: 'balance-account',
            categoryId: null,
            createdAt: new Date(),
            updatedAt: new Date(),
        })

        const update = await app.request('/api/v1/transactions/amount-edit', {
            method: 'PATCH',
            headers: { ...authHeader(TOKEN_USER_1), 'Content-Type': 'application/json' },
            body: JSON.stringify({ amount: 50 }),
        })
        expect(update.status).toBe(200)

        const account = await app.request('/api/v1/accounts/balance-account', {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(account.status).toBe(200)
        expect(((await account.json()) as any).data.currentBalance).toBe(50)
    })

    it('Moves an expense to another account and removes the old account effect', async () => {
        accounts.push(
            {
                id: 'old-account',
                userProfileId: 'profile-auth-user-1',
                name: 'Old account',
                currentBalance: 70,
                goal: null,
                color: '#000',
                icon: 'i',
            },
            {
                id: 'new-account',
                userProfileId: 'profile-auth-user-1',
                name: 'New account',
                currentBalance: 200,
                goal: null,
                color: '#000',
                icon: 'i',
            },
        )
        transactions.push({
            id: 'account-edit',
            userProfileId: 'profile-auth-user-1',
            type: 'EXPENSE',
            amount: 30,
            date: '2026-06-01',
            accountId: 'old-account',
            categoryId: null,
            createdAt: new Date(),
            updatedAt: new Date(),
        })

        const update = await app.request('/api/v1/transactions/account-edit', {
            method: 'PATCH',
            headers: { ...authHeader(TOKEN_USER_1), 'Content-Type': 'application/json' },
            body: JSON.stringify({ accountId: 'new-account' }),
        })
        expect(update.status).toBe(200)

        const [oldAccount, newAccount] = await Promise.all([
            app.request('/api/v1/accounts/old-account', { headers: authHeader(TOKEN_USER_1) }),
            app.request('/api/v1/accounts/new-account', { headers: authHeader(TOKEN_USER_1) }),
        ])
        expect(((await oldAccount.json()) as any).data.currentBalance).toBe(100)
        expect(((await newAccount.json()) as any).data.currentBalance).toBe(170)
    })

    it('rejects changing a transaction to an unsupported type', async () => {
        accounts.push({
            id: 'type-account',
            userProfileId: 'profile-auth-user-1',
            name: 'Type account',
            currentBalance: 80,
            goal: null,
            color: '#000',
            icon: 'i',
        })
        transactions.push({
            id: 'type-edit',
            userProfileId: 'profile-auth-user-1',
            type: 'EXPENSE',
            amount: 20,
            date: '2026-06-01',
            accountId: 'type-account',
            categoryId: 'category-1',
            createdAt: new Date(),
            updatedAt: new Date(),
        })

        const update = await app.request('/api/v1/transactions/type-edit', {
            method: 'PATCH',
            headers: { ...authHeader(TOKEN_USER_1), 'Content-Type': 'application/json' },
            body: JSON.stringify({ type: 'ADJUSTMENT', amount: -5 }),
        })
        expect(update.status).toBe(422)
    })

    it('Changes transfer endpoints and recalculates both account balances', async () => {
        for (const [id, currentBalance] of [
            ['from-old', 75],
            ['to-old', 75],
            ['from-new', 200],
            ['to-new', 75],
        ] as const) {
            accounts.push({
                id,
                userProfileId: 'profile-auth-user-1',
                name: id,
                currentBalance,
                goal: null,
                color: '#000',
                icon: 'i',
            })
        }
        transactions.push({
            id: 'transfer-edit',
            userProfileId: 'profile-auth-user-1',
            type: 'TRANSFER',
            amount: 25,
            date: '2026-06-01',
            accountId: null,
            fromAccountId: 'from-old',
            toAccountId: 'to-old',
            categoryId: null,
            createdAt: new Date(),
            updatedAt: new Date(),
        })

        const update = await app.request('/api/v1/transactions/transfer-edit', {
            method: 'PATCH',
            headers: { ...authHeader(TOKEN_USER_1), 'Content-Type': 'application/json' },
            body: JSON.stringify({ fromAccountId: 'from-new', toAccountId: 'to-new' }),
        })
        expect(update.status).toBe(200)

        const responses = await Promise.all(
            ['from-old', 'to-old', 'from-new', 'to-new'].map((id) =>
                app.request(`/api/v1/accounts/${id}`, { headers: authHeader(TOKEN_USER_1) }),
            ),
        )
        const balances = await Promise.all(
            responses.map(async (response) => ((await response.json()) as any).data.currentBalance),
        )
        expect(balances).toEqual([100, 50, 175, 100])
    })

    it('Moves a transaction across months and removes its old-month list result', async () => {
        transactions.push({
            id: 'month-edit',
            userProfileId: 'profile-auth-user-1',
            type: 'EXPENSE',
            amount: 12,
            date: '2026-05-31T00:00:00.000Z',
            accountId: 'account-1',
            categoryId: null,
            createdAt: new Date(),
            updatedAt: new Date(),
        })

        const update = await app.request('/api/v1/transactions/month-edit', {
            method: 'PATCH',
            headers: { ...authHeader(TOKEN_USER_1), 'Content-Type': 'application/json' },
            body: JSON.stringify({ date: '2026-06-01' }),
        })
        expect(update.status).toBe(200)

        const [may, june] = await Promise.all([
            app.request('/api/v1/transactions?month=2026-05', {
                headers: authHeader(TOKEN_USER_1),
            }),
            app.request('/api/v1/transactions?month=2026-06', {
                headers: authHeader(TOKEN_USER_1),
            }),
        ])
        expect(((await may.json()) as any).meta.total).toBe(0)
        expect(((await june.json()) as any).meta.total).toBe(1)
    })

    it('Rejects invalid transaction calendar dates', async () => {
        const res = await app.request('/api/v1/transactions', {
            method: 'POST',
            headers: { ...authHeader(TOKEN_USER_1), 'Content-Type': 'application/json' },
            body: JSON.stringify({
                type: 'EXPENSE',
                amount: 1,
                date: '2026-02-30',
                accountId: 'account-1',
            }),
        })

        expect(res.status).toBe(422)
    })

    it('Rejects invalid transaction month filters', async () => {
        const res = await app.request('/api/v1/transactions?month=2026-13', {
            headers: authHeader(TOKEN_USER_1),
        })

        expect(res.status).toBe(422)
    })

    it('Rejects invalid transaction date filters', async () => {
        const res = await app.request('/api/v1/transactions?startDate=2026-02-30', {
            headers: authHeader(TOKEN_USER_1),
        })

        expect(res.status).toBe(422)
    })

    it('lists every transaction and rejects the removed includeArchived filter', async () => {
        // create account for user1
        const acc = {
            id: 'acct-1',
            userProfileId: 'profile-auth-user-1',
            name: 'A',
            currentBalance: 0,
            goal: null,
            color: '#000',
            icon: 'i',
        }
        accounts.push(acc)

        // All persisted transactions are active.
        transactions.push({
            id: 't1',
            userProfileId: acc.userProfileId,
            type: 'EXPENSE',
            amount: 5,
            date: '2026-06-01',
            accountId: acc.id,
            account: {
                id: acc.id,
                name: acc.name,
                color: acc.color,
                icon: acc.icon,
                systemKey: 'DEFAULT',
            },
            createdAt: new Date(),
            updatedAt: new Date(),
        })
        transactions.push({
            id: 't2',
            userProfileId: acc.userProfileId,
            type: 'EXPENSE',
            amount: 7,
            date: '2026-06-02',
            accountId: acc.id,
            account: {
                id: acc.id,
                name: acc.name,
                color: acc.color,
                icon: acc.icon,
                systemKey: 'DEFAULT',
            },
            createdAt: new Date(),
            updatedAt: new Date(),
        })

        const res1 = await app.request('/api/v1/transactions', {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(res1.status).toBe(200)
        const body1 = (await res1.json()) as MetaBody<any[]>
        expectTransactionListEnvelope(body1)
        expect(body1.data).toHaveLength(2)
        expect(body1.data[0].account).toMatchObject({ isSystem: true })
        expect(body1.data[0].account).not.toHaveProperty('systemKey')
        expect(body1.meta).toMatchObject({ page: 1, pageSize: 25, total: 2, totalPages: 1 })

        const res2 = await app.request('/api/v1/transactions?includeArchived=true', {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(res2.status).toBe(422)
    })

    it('Filtering by type and accountId works and pagination meta returned', async () => {
        const acc = {
            id: 'acct-p',
            userProfileId: 'profile-auth-user-1',
            name: 'A',
            currentBalance: 0,
            goal: null,
            color: '#000',
            icon: 'i',
        }
        accounts.push(acc)
        // create multiple
        for (let i = 0; i < 30; i++)
            transactions.push({
                id: `tp-${i}`,
                userProfileId: acc.userProfileId,
                type: i % 2 === 0 ? 'INCOME' : 'EXPENSE',
                amount: 10,
                date: `2026-06-${String(30 - i).padStart(2, '0')}`,
                accountId: acc.id,
                createdAt: new Date(),
                updatedAt: new Date(),
            })

        const res = await app.request(
            '/api/v1/transactions?type=INCOME&page=2&pageSize=5&accountId=' + acc.id,
            { headers: authHeader(TOKEN_USER_1) },
        )
        expect(res.status).toBe(200)
        const body = (await res.json()) as MetaBody<any[]>
        expectTransactionListEnvelope(body)
        expect(body.data.length).toBe(5)
        expect(body.meta.page).toBe(2)
        expect(body.meta.pageSize).toBe(5)
        expect(body.meta.total).toBe(15)
        expect(body.meta.totalPages).toBe(3)
    })

    it('User-scoped reads do not leak another user transaction', async () => {
        const acc1 = {
            id: 'acct-u1',
            userProfileId: 'profile-auth-user-1',
            name: 'A1',
            currentBalance: 0,
            goal: null,
            color: '#000',
            icon: 'i',
        }
        const acc2 = {
            id: 'acct-u2',
            userProfileId: 'profile-auth-user-2',
            name: 'A2',
            currentBalance: 0,
            goal: null,
            color: '#000',
            icon: 'i',
        }
        accounts.push(acc1, acc2)

        const createRes = await app.request('/api/v1/transactions', {
            method: 'POST',
            headers: { ...authHeader(TOKEN_USER_2), 'Content-Type': 'application/json' },
            body: JSON.stringify({
                type: 'INCOME',
                amount: 12,
                date: '2026-06-03',
                accountId: acc2.id,
            }),
        })
        expect(createRes.status).toBe(201)
        const created = (await createRes.json()) as SuccessBody<any>

        const listRes = await app.request('/api/v1/transactions', {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(listRes.status).toBe(200)
        const listBody = (await listRes.json()) as MetaBody<any[]>
        expect(listBody.data.find((tx) => tx.id === created.data.id)).toBeUndefined()

        const getRes = await app.request('/api/v1/transactions/' + created.data.id, {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(getRes.status).toBe(404)
    })

    it('DELETE permanently removes a transaction and reverses its balance effect once', async () => {
        const acc = {
            id: 'acct-b',
            userProfileId: 'profile-auth-user-1',
            name: 'A',
            currentBalance: 50,
            goal: null,
            color: '#000',
            icon: 'i',
        }
        accounts.push(acc)
        const tx = {
            id: 'bal-1',
            userProfileId: acc.userProfileId,
            type: 'EXPENSE',
            amount: 50,
            date: '2026-06-01',
            accountId: acc.id,
            createdAt: new Date(),
            updatedAt: new Date(),
        }
        transactions.push(tx)

        const del = await app.request('/api/v1/transactions/' + tx.id, {
            method: 'DELETE',
            headers: authHeader(TOKEN_USER_1),
        })
        expect(del.status).toBe(200)
        expect(transactions.some((transaction) => transaction.id === tx.id)).toBe(false)

        const list = await app.request('/api/v1/transactions', {
            headers: authHeader(TOKEN_USER_1),
        })
        const listBody = (await list.json()) as any
        expect(listBody.data.find((t: any) => t.id === tx.id)).toBeUndefined()

        const accRes = await app.request('/api/v1/accounts/' + acc.id, {
            headers: authHeader(TOKEN_USER_1),
        })
        const accBody = (await accRes.json()) as any
        expect(accBody.data.currentBalance).toBe(100)

        const repeatedDelete = await app.request('/api/v1/transactions/' + tx.id, {
            method: 'DELETE',
            headers: authHeader(TOKEN_USER_1),
        })
        expect(repeatedDelete.status).toBe(404)
        const repeatedBalance = await app.request('/api/v1/accounts/' + acc.id, {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(((await repeatedBalance.json()) as any).data.currentBalance).toBe(100)
    })

    it('authenticates and strictly validates the transaction overview query', async () => {
        const unauthorized = await app.request('/api/v1/transactions/overview')
        expect(unauthorized.status).toBe(401)

        for (const query of [
            '',
            '?month=2026-13',
            '?month=2026-12&type=ADJUSTMENT',
            '?month=2026-12&page=2',
            '?month=2026-12&pageSize=10',
            '?month=2026-12&unknown=value',
            `?month=2026-12&search=${'x'.repeat(121)}`,
        ]) {
            const response = await app.request(`/api/v1/transactions/overview${query}`, {
                headers: authHeader(TOKEN_USER_1),
            })
            expect(response.status).toBe(422)
        }
    })

    it('aggregates all matching transactions with integer-cent precision and category metadata', async () => {
        categories.push({
            id: 'overview-groceries',
            userProfileId: 'profile-auth-user-1',
            sectionId: 'overview-living',
            name: 'Groceries',
            icon: 'basket',
            section: { id: 'overview-living', name: 'Living', color: 'success' },
        })
        transactions.push(
            {
                id: 'overview-before-month',
                userProfileId: 'profile-auth-user-1',
                type: 'INCOME',
                amount: 1000,
                date: new Date('2026-11-30T23:59:59.999Z'),
                categoryId: null,
                createdAt: new Date(),
                updatedAt: new Date(),
            },
            {
                id: 'overview-after-month',
                userProfileId: 'profile-auth-user-1',
                type: 'EXPENSE',
                amount: 100,
                date: new Date('2027-01-01T00:00:00.000Z'),
                categoryId: null,
                createdAt: new Date(),
                updatedAt: new Date(),
            },
            {
                id: 'overview-expense',
                userProfileId: 'profile-auth-user-1',
                type: 'EXPENSE',
                amount: 3.01,
                date: new Date('2026-12-01T00:00:00.000Z'),
                categoryId: 'overview-groceries',
                createdAt: new Date(),
                updatedAt: new Date(),
            },
            {
                id: 'overview-transfer',
                userProfileId: 'profile-auth-user-1',
                type: 'TRANSFER',
                amount: 20,
                date: new Date('2026-12-31T00:00:00.000Z'),
                accountId: null,
                fromAccountId: 'source',
                toAccountId: 'destination',
                categoryId: null,
                createdAt: new Date(),
                updatedAt: new Date(),
            },
        )
        for (let index = 0; index < 101; index += 1) {
            transactions.push({
                id: `overview-income-${index}`,
                userProfileId: 'profile-auth-user-1',
                type: 'INCOME',
                amount: 0.01,
                date: new Date('2026-12-31T00:00:00.000Z'),
                accountId: 'overview-account',
                categoryId: null,
                createdAt: new Date(),
                updatedAt: new Date(),
            })
        }

        const response = await app.request('/api/v1/transactions/overview?month=2026-12', {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(response.status).toBe(200)
        const body = (await response.json()) as SuccessBody<any>
        expect(body.data.totals).toEqual({
            incomeTotal: 1.01,
            expenseTotal: 3.01,
            transferTotal: 20,
            netTotal: -2,
            transactionCount: 103,
        })
        expect(body.data.counts).toEqual({ income: 101, expense: 1, transfer: 1 })
        expect(body.data.dailyCashFlow).toHaveLength(31)
        expect(body.data.dailyCashFlow[0]).toMatchObject({
            date: '2026-12-01',
            expenseTotal: 3.01,
            netTotal: -3.01,
        })
        expect(body.data.dailyCashFlow[30]).toMatchObject({
            date: '2026-12-31',
            incomeTotal: 1.01,
            transferTotal: 20,
            netTotal: 1.01,
        })
        expect(body.data.expenseBreakdown).toEqual([
            {
                categoryId: 'overview-groceries',
                name: 'Groceries',
                icon: 'basket',
                section: { id: 'overview-living', name: 'Living', color: 'success' },
                total: 3.01,
                transactionCount: 1,
                percentage: 100,
            },
        ])
        const dailyTotals = body.data.dailyCashFlow.reduce(
            (totals: any, day: any) => ({
                incomeTotal: Math.round((totals.incomeTotal + day.incomeTotal) * 100) / 100,
                expenseTotal: Math.round((totals.expenseTotal + day.expenseTotal) * 100) / 100,
                transferTotal: Math.round((totals.transferTotal + day.transferTotal) * 100) / 100,
            }),
            { incomeTotal: 0, expenseTotal: 0, transferTotal: 0 },
        )
        expect(dailyTotals).toEqual({
            incomeTotal: body.data.totals.incomeTotal,
            expenseTotal: body.data.totals.expenseTotal,
            transferTotal: body.data.totals.transferTotal,
        })

        const history = await app.request(
            '/api/v1/transactions?month=2026-12&page=1&pageSize=100',
            { headers: authHeader(TOKEN_USER_1) },
        )
        expect(((await history.json()) as MetaBody<any[]>).meta.total).toBe(
            body.data.totals.transactionCount,
        )
    })

    it('shares search and account filter semantics with transaction history', async () => {
        accounts.push(
            {
                id: 'overview-filter-account',
                userProfileId: 'profile-auth-user-1',
                name: 'Filter account',
                currentBalance: 0,
            },
            {
                id: 'overview-filter-account-2',
                userProfileId: 'profile-auth-user-1',
                name: 'Other filter account',
                currentBalance: 0,
            },
        )
        categories.push({
            id: 'overview-filter-category',
            userProfileId: 'profile-auth-user-1',
            sectionId: 'overview-filter-section',
            name: 'Dining',
            icon: 'food',
            section: { id: 'overview-filter-section', name: 'Living', color: 'primary' },
        })
        transactions.push(
            {
                id: 'overview-coffee',
                userProfileId: 'profile-auth-user-1',
                type: 'INCOME',
                amount: 10,
                date: new Date('2026-12-02T00:00:00.000Z'),
                accountId: 'overview-filter-account',
                merchant: 'Coffee refund',
                note: null,
                categoryId: null,
                createdAt: new Date(),
                updatedAt: new Date(),
            },
            {
                id: 'overview-lunch',
                userProfileId: 'profile-auth-user-1',
                type: 'EXPENSE',
                amount: 15,
                date: new Date('2026-12-03T00:00:00.000Z'),
                accountId: 'overview-filter-account',
                merchant: 'Cafe',
                note: 'team lunch',
                categoryId: 'overview-filter-category',
                createdAt: new Date(),
                updatedAt: new Date(),
            },
            {
                id: 'overview-transfer-filter',
                userProfileId: 'profile-auth-user-1',
                type: 'TRANSFER',
                amount: 20,
                date: new Date('2026-12-04T00:00:00.000Z'),
                accountId: null,
                fromAccountId: 'overview-filter-account',
                toAccountId: 'overview-filter-account-2',
                merchant: null,
                note: 'savings transfer',
                categoryId: null,
                createdAt: new Date(),
                updatedAt: new Date(),
            },
        )

        const searchResponse = await app.request(
            '/api/v1/transactions/overview?month=2026-12&search=lunch&categoryId=overview-filter-category',
            { headers: authHeader(TOKEN_USER_1) },
        )
        expect(searchResponse.status).toBe(200)
        const searchData = ((await searchResponse.json()) as SuccessBody<any>).data
        expect(searchData.totals.transactionCount).toBe(1)
        expect(searchData.totals.expenseTotal).toBe(15)

        const accountResponse = await app.request(
            '/api/v1/transactions/overview?month=2026-12&accountId=overview-filter-account',
            { headers: authHeader(TOKEN_USER_1) },
        )
        expect(((await accountResponse.json()) as SuccessBody<any>).data.totals).toMatchObject({
            transactionCount: 2,
            transferTotal: 0,
        })
        const transferAccountResponse = await app.request(
            '/api/v1/transactions/overview?month=2026-12&type=TRANSFER&accountId=overview-filter-account',
            { headers: authHeader(TOKEN_USER_1) },
        )
        expect(
            ((await transferAccountResponse.json()) as SuccessBody<any>).data.totals
                .transactionCount,
        ).toBe(0)

        const history = await app.request(
            '/api/v1/transactions?month=2026-12&search=lunch&categoryId=overview-filter-category',
            { headers: authHeader(TOKEN_USER_1) },
        )
        expect(((await history.json()) as MetaBody<any[]>).meta.total).toBe(
            searchData.totals.transactionCount,
        )
    })

    it('matches transaction merchant and note searches without regard to case', async () => {
        transactions.push(
            {
                id: 'case-insensitive-merchant',
                userProfileId: 'profile-auth-user-1',
                type: 'EXPENSE',
                amount: 25,
                date: new Date('2026-12-10T00:00:00.000Z'),
                accountId: 'case-insensitive-account',
                merchant: 'Groceries',
                note: null,
                categoryId: null,
                createdAt: new Date(),
                updatedAt: new Date(),
            },
            {
                id: 'case-insensitive-note',
                userProfileId: 'profile-auth-user-1',
                type: 'INCOME',
                amount: 100,
                date: new Date('2026-12-10T00:00:00.000Z'),
                accountId: 'case-insensitive-account',
                merchant: null,
                note: 'Monthly Salary',
                categoryId: null,
                createdAt: new Date(),
                updatedAt: new Date(),
            },
        )

        for (const search of ['groceries', 'GROCERIES', 'gRoCeRiEs']) {
            const [history, overview] = await Promise.all([
                app.request(`/api/v1/transactions?search=${search}`, {
                    headers: authHeader(TOKEN_USER_1),
                }),
                app.request(`/api/v1/transactions/overview?month=2026-12&search=${search}`, {
                    headers: authHeader(TOKEN_USER_1),
                }),
            ])
            expect(((await history.json()) as MetaBody<any[]>).meta.total).toBe(1)
            expect(((await overview.json()) as SuccessBody<any>).data.totals.transactionCount).toBe(
                1,
            )
        }

        const noteHistory = await app.request('/api/v1/transactions?search=salary', {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(((await noteHistory.json()) as MetaBody<any[]>).meta.total).toBe(1)

        const partialMerchant = await app.request('/api/v1/transactions?search=groc', {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(((await partialMerchant.json()) as MetaBody<any[]>).meta.total).toBe(1)

        const nonMatch = await app.request('/api/v1/transactions?search=grocery', {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(((await nonMatch.json()) as MetaBody<any[]>).meta.total).toBe(0)
    })

    it('returns a zero-filled leap-month series when there are no matching transactions', async () => {
        transactions.push(
            {
                id: 'leap-month-before',
                userProfileId: 'profile-auth-user-1',
                type: 'INCOME',
                amount: 10,
                date: new Date('2024-01-31T23:59:59.999Z'),
                categoryId: null,
            },
            {
                id: 'leap-month-after',
                userProfileId: 'profile-auth-user-1',
                type: 'EXPENSE',
                amount: 10,
                date: new Date('2024-03-01T00:00:00.000Z'),
                categoryId: null,
            },
        )
        const response = await app.request('/api/v1/transactions/overview?month=2024-02', {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(response.status).toBe(200)
        const data = ((await response.json()) as SuccessBody<any>).data
        expect(data.totals).toEqual({
            incomeTotal: 0,
            expenseTotal: 0,
            transferTotal: 0,
            netTotal: 0,
            transactionCount: 0,
        })
        expect(data.counts).toEqual({ income: 0, expense: 0, transfer: 0 })
        expect(data.dailyCashFlow).toHaveLength(29)
        expect(data.dailyCashFlow[0]).toMatchObject({
            date: '2024-02-01',
            incomeTotal: 0,
            expenseTotal: 0,
            transferTotal: 0,
            netTotal: 0,
        })
        expect(data.expenseBreakdown).toEqual([])
    })

    it('keeps expense fallback groups and orders equal totals by category ID', async () => {
        transactions.push(
            {
                id: 'fallback-category-b',
                userProfileId: 'profile-auth-user-1',
                type: 'EXPENSE',
                amount: 2,
                date: new Date('2026-12-01T00:00:00.000Z'),
                categoryId: 'legacy-b',
            },
            {
                id: 'fallback-category-a',
                userProfileId: 'profile-auth-user-1',
                type: 'EXPENSE',
                amount: 2,
                date: new Date('2026-12-02T00:00:00.000Z'),
                categoryId: 'legacy-a',
            },
            {
                id: 'fallback-category-null',
                userProfileId: 'profile-auth-user-1',
                type: 'EXPENSE',
                amount: 1,
                date: new Date('2026-12-03T00:00:00.000Z'),
                categoryId: null,
            },
        )

        const response = await app.request('/api/v1/transactions/overview?month=2026-12', {
            headers: authHeader(TOKEN_USER_1),
        })
        const data = ((await response.json()) as SuccessBody<any>).data
        expect(data.totals.expenseTotal).toBe(5)
        expect(data.expenseBreakdown).toEqual([
            {
                categoryId: 'legacy-a',
                name: null,
                icon: null,
                section: null,
                total: 2,
                transactionCount: 1,
                percentage: 40,
            },
            {
                categoryId: 'legacy-b',
                name: null,
                icon: null,
                section: null,
                total: 2,
                transactionCount: 1,
                percentage: 40,
            },
            {
                categoryId: null,
                name: null,
                icon: null,
                section: null,
                total: 1,
                transactionCount: 1,
                percentage: 20,
            },
        ])
    })

    it('rejects overview filters for accounts or categories owned by another user', async () => {
        accounts.push({
            id: 'overview-foreign-account',
            userProfileId: 'profile-auth-user-2',
            name: 'Foreign account',
        })
        categories.push({
            id: 'overview-foreign-category',
            userProfileId: 'profile-auth-user-2',
            sectionId: 'foreign-section',
            name: 'Foreign category',
            icon: 'x',
        })

        for (const filter of [
            'accountId=overview-foreign-account',
            'categoryId=overview-foreign-category',
        ]) {
            const response = await app.request(
                `/api/v1/transactions/overview?month=2026-12&${filter}`,
                { headers: authHeader(TOKEN_USER_1) },
            )
            expect(response.status).toBe(404)
        }
    })
})
