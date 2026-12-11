/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../app.js'
import { prisma } from '../db/prisma.js'
import { supabase } from '../lib/supabase.js'
import { TEST_AUTH_USER_1, authHeader, clone, createSupabaseGetUserMock } from './test-utils.js'

type SuccessBody<T> = { data: T }

vi.mock('../lib/supabase.js', () => ({
    supabase: { auth: { getUser: vi.fn() } },
}))

vi.mock('../db/prisma.js', () => ({
    prisma: {
        $transaction: vi.fn(),
        userProfile: { upsert: vi.fn() },
        section: { upsert: vi.fn() },
        category: { upsert: vi.fn() },
        account: { findUnique: vi.fn(), findMany: vi.fn(), upsert: vi.fn() },
        transaction: { findMany: vi.fn() },
    },
}))

const TOKEN_USER_1 = TEST_AUTH_USER_1.token

const profilesByAuthUserId = new Map<string, any>()
let transactions: any[] = []

const configureSupabaseMock = () => {
    ;(supabase.auth.getUser as any).mockImplementation(
        createSupabaseGetUserMock(undefined, 'Invalid'),
    )
}

const configurePrismaMock = () => {
    ;(prisma.$transaction as any).mockImplementation(async (operation: any) => operation(prisma))
    ;(prisma.section.upsert as any).mockResolvedValue({ id: 'default-other' })
    ;(prisma.category.upsert as any).mockResolvedValue({})
    ;(prisma.account.findUnique as any).mockResolvedValue(null)
    ;(prisma.account.findMany as any).mockResolvedValue([])
    ;(prisma.account.upsert as any).mockResolvedValue({})
    ;(prisma.userProfile.upsert as any).mockImplementation(async ({ where, create }: any) => {
        const existing = profilesByAuthUserId.get(where.authUserId)
        if (existing) return clone(existing)
        const p = {
            id: `profile-${where.authUserId}`,
            authUserId: create.authUserId,
            email: create.email ?? null,
        }
        profilesByAuthUserId.set(where.authUserId, p)
        return clone(p)
    })
    ;(prisma.transaction.findMany as any).mockImplementation(async ({ where, take }: any) => {
        let list = transactions.filter((t) => t.userProfileId === where.userProfileId)
        if (where.date) {
            const gte = where.date.gte
            const lt = where.date.lt
            list = list.filter(
                (t) => new Date(t.date) >= new Date(gte) && new Date(t.date) < new Date(lt),
            )
        }
        // order desc by date
        list = list.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
        if (take) list = list.slice(0, take)
        return clone(list)
    })
}

beforeEach(() => {
    vi.clearAllMocks()
    profilesByAuthUserId.clear()
    transactions = []
    configureSupabaseMock()
    configurePrismaMock()
})

describe('Monthly Summary API', () => {
    it('GET /api/v1/summary/monthly without token returns 401', async () => {
        const res = await app.request('/api/v1/summary/monthly')
        expect(res.status).toBe(401)
    })

    it('GET /api/v1/summary/monthly with invalid month returns 422', async () => {
        const res = await app.request('/api/v1/summary/monthly?month=invalid', {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(res.status).toBe(422)
    })

    it('rejects a calendar-invalid month', async () => {
        const res = await app.request('/api/v1/summary/monthly?month=2026-99', {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(res.status).toBe(422)
    })

    it('includes the first and last instants of the selected month only', async () => {
        transactions.push(
            {
                id: 'before',
                userProfileId: 'profile-auth-user-1',
                type: 'EXPENSE',
                amount: 10,
                date: '2026-05-31T23:59:59.999Z',
                accountId: 'a1',
            },
            {
                id: 'first',
                userProfileId: 'profile-auth-user-1',
                type: 'EXPENSE',
                amount: 20,
                date: '2026-06-01T00:00:00.000Z',
                accountId: 'a1',
            },
            {
                id: 'last',
                userProfileId: 'profile-auth-user-1',
                type: 'EXPENSE',
                amount: 30,
                date: '2026-06-30T23:59:59.999Z',
                accountId: 'a1',
            },
            {
                id: 'after',
                userProfileId: 'profile-auth-user-1',
                type: 'EXPENSE',
                amount: 40,
                date: '2026-07-01T00:00:00.000Z',
                accountId: 'a1',
            },
        )

        const res = await app.request('/api/v1/summary/monthly?month=2026-06', {
            headers: authHeader(TOKEN_USER_1),
        })
        const body = (await res.json()) as SuccessBody<any>

        expect(body.data.period).toEqual({ startDate: '2026-06-01', endDate: '2026-06-30' })
        expect(body.data.totals.transactionCount).toBe(2)
        expect(body.data.totals.expenseTotal).toBe(50)
    })

    it('rolls December into January when calculating the next month boundary', async () => {
        transactions.push(
            {
                id: 'december-last',
                userProfileId: 'profile-auth-user-1',
                type: 'EXPENSE',
                amount: 25,
                date: '2026-12-31T23:59:59.999Z',
                accountId: 'a1',
            },
            {
                id: 'january-first',
                userProfileId: 'profile-auth-user-1',
                type: 'EXPENSE',
                amount: 50,
                date: '2027-01-01T00:00:00.000Z',
                accountId: 'a1',
            },
        )

        const res = await app.request('/api/v1/summary/monthly?month=2026-12', {
            headers: authHeader(TOKEN_USER_1),
        })
        const body = (await res.json()) as SuccessBody<any>

        expect(body.data.period).toEqual({ startDate: '2026-12-01', endDate: '2026-12-31' })
        expect(body.data.totals.expenseTotal).toBe(25)
    })

    it('includes February 29 in leap years', async () => {
        transactions.push({
            id: 'leap-day',
            userProfileId: 'profile-auth-user-1',
            type: 'EXPENSE',
            amount: 29,
            date: '2028-02-29T23:59:59.999Z',
            accountId: 'a1',
        })

        const res = await app.request('/api/v1/summary/monthly?month=2028-02', {
            headers: authHeader(TOKEN_USER_1),
        })
        const body = (await res.json()) as SuccessBody<any>

        expect(body.data.period).toEqual({ startDate: '2028-02-01', endDate: '2028-02-29' })
        expect(body.data.totals.expenseTotal).toBe(29)
    })

    it('uses UTC month boundaries for offset timestamps', async () => {
        transactions.push({
            id: 'offset-boundary',
            userProfileId: 'profile-auth-user-1',
            type: 'EXPENSE',
            amount: 15,
            date: '2026-05-31T23:30:00-05:00',
            accountId: 'a1',
        })

        const mayResponse = await app.request('/api/v1/summary/monthly?month=2026-05', {
            headers: authHeader(TOKEN_USER_1),
        })
        const juneResponse = await app.request('/api/v1/summary/monthly?month=2026-06', {
            headers: authHeader(TOKEN_USER_1),
        })
        const mayBody = (await mayResponse.json()) as SuccessBody<any>
        const juneBody = (await juneResponse.json()) as SuccessBody<any>

        expect(mayBody.data.totals.transactionCount).toBe(0)
        expect(juneBody.data.totals.expenseTotal).toBe(15)
    })

    it('Defaults to current month when month not provided', async () => {
        // create a transaction for current month
        const now = new Date()
        const iso = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 5)).toISOString()
        transactions.push({
            id: 't1',
            userProfileId: 'profile-auth-user-1',
            type: 'EXPENSE',
            amount: 10,
            date: iso,
            accountId: 'a1',
            categoryId: null,
            account: { id: 'a1', name: 'A', color: '#000', icon: 'i' },
        })

        const res = await app.request('/api/v1/summary/monthly', {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(res.status).toBe(200)
        const body = (await res.json()) as SuccessBody<any>
        expect(body.data).toBeDefined()
        expect(body.data.totals.transactionCount).toBe(1)
    })

    it('exposes default-account metadata in dashboard account summaries without leaking systemKey', async () => {
        const iso = '2026-06-05T00:00:00.000Z'
        transactions.push({
            id: 'default-account-income',
            userProfileId: 'profile-auth-user-1',
            type: 'INCOME',
            amount: 25,
            date: iso,
            accountId: 'default-account',
            categoryId: null,
            account: {
                id: 'default-account',
                name: 'Renamed default',
                color: 'primary',
                icon: 'wallet',
                systemKey: 'DEFAULT',
            },
        })

        const response = await app.request('/api/v1/summary/monthly?month=2026-06', {
            headers: authHeader(TOKEN_USER_1),
        })
        const body = (await response.json()) as SuccessBody<any>

        expect(body.data.accountBreakdown[0]).toMatchObject({
            accountId: 'default-account',
            name: 'Renamed default',
            isSystem: true,
        })
        expect(body.data.recentTransactions[0].account).toMatchObject({
            id: 'default-account',
            name: 'Renamed default',
            isSystem: true,
        })
        expect(body.data.recentTransactions[0].account).not.toHaveProperty('systemKey')
    })

    it('Summary includes all persisted transactions', async () => {
        const iso = '2026-06-05T00:00:00.000Z'
        transactions.push({
            id: 't1',
            userProfileId: 'profile-auth-user-1',
            type: 'EXPENSE',
            amount: 10,
            date: iso,
            accountId: 'a1',
            categoryId: null,
        })
        transactions.push({
            id: 't2',
            userProfileId: 'profile-auth-user-1',
            type: 'EXPENSE',
            amount: 20,
            date: iso,
            accountId: 'a1',
            categoryId: null,
        })

        const res = await app.request('/api/v1/summary/monthly?month=2026-06', {
            headers: authHeader(TOKEN_USER_1),
        })
        const body = (await res.json()) as SuccessBody<any>
        expect(body.data.totals.transactionCount).toBe(2)
        expect(body.data.totals.expenseTotal).toBe(30)
    })

    it('Calculates income, expense, transfer and net totals correctly', async () => {
        const iso = '2026-06-10T00:00:00.000Z'
        transactions.push({
            id: 'i1',
            userProfileId: 'profile-auth-user-1',
            type: 'INCOME',
            amount: 500,
            date: iso,
            accountId: 'a1',
            categoryId: 'c1',
            category: {
                id: 'c1',
                name: 'Salary',
                icon: 's',
                section: { id: 'sec1', name: 'Income', color: '#fff' },
            },
            account: { id: 'a1', name: 'Checking', color: '#000', icon: 'w' },
        })
        transactions.push({
            id: 'e1',
            userProfileId: 'profile-auth-user-1',
            type: 'EXPENSE',
            amount: 200,
            date: iso,
            accountId: 'a1',
            categoryId: 'c2',
            category: {
                id: 'c2',
                name: 'Groceries',
                icon: 'g',
                section: { id: 'sec2', name: 'Food', color: '#0f0' },
            },
        })
        transactions.push({
            id: 't1',
            userProfileId: 'profile-auth-user-1',
            type: 'TRANSFER',
            amount: 100,
            date: iso,
            fromAccountId: 'a1',
            toAccountId: 'a2',
            fromAccount: { id: 'a1', name: 'A1' },
            toAccount: { id: 'a2', name: 'A2' },
        })

        const res = await app.request('/api/v1/summary/monthly?month=2026-06&recentLimit=3', {
            headers: authHeader(TOKEN_USER_1),
        })
        const body = (await res.json()) as SuccessBody<any>
        expect(body.data.totals.incomeTotal).toBe(500)
        expect(body.data.totals.expenseTotal).toBe(200)
        expect(body.data.totals.transferTotal).toBe(100)
        expect(body.data.totals.netTotal).toBe(300) // 500 - 200
        expect(body.data.recentTransactions.length).toBe(3)
    })

    it('includes Uncategorized in income and expense category breakdowns', async () => {
        const iso = '2026-06-10T00:00:00.000Z'
        transactions.push({
            id: 'uncategorized-expense',
            userProfileId: 'profile-auth-user-1',
            type: 'EXPENSE',
            amount: 25,
            date: iso,
            accountId: 'a1',
            categoryId: 'default-uncategorized',
            category: {
                id: 'default-uncategorized',
                name: 'Uncategorized',
                icon: 'coins',
                section: { id: 'other', name: 'Other', color: '#000' },
            },
        })

        const response = await app.request('/api/v1/summary/monthly?month=2026-06', {
            headers: authHeader(TOKEN_USER_1),
        })
        const body = (await response.json()) as SuccessBody<any>

        expect(body.data.topExpenseCategories).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    categoryId: 'default-uncategorized',
                    name: 'Uncategorized',
                    total: 25,
                }),
            ]),
        )
    })

    it('Top categories calculated and percentages avoid division by zero', async () => {
        const iso = '2026-06-12T00:00:00.000Z'
        transactions.push({
            id: 'e1',
            userProfileId: 'profile-auth-user-1',
            type: 'EXPENSE',
            amount: 0,
            date: iso,
            accountId: 'a1',
            categoryId: 'c1',
            category: {
                id: 'c1',
                name: 'Foo',
                icon: 'i',
                section: { id: 's1', name: 'S', color: '#000' },
            },
        })
        // expense total is 0
        const res = await app.request('/api/v1/summary/monthly?month=2026-06', {
            headers: authHeader(TOKEN_USER_1),
        })
        const body = (await res.json()) as SuccessBody<any>
        expect(Array.isArray(body.data.topExpenseCategories)).toBe(true)
        // percentage when total zero should be 0
        if (body.data.topExpenseCategories.length)
            expect(body.data.topExpenseCategories[0].percentage).toBe(0)
    })

    it('keeps fractional expenses and transfers exact', async () => {
        const iso = '2026-06-12T00:00:00.000Z'
        transactions.push(
            {
                id: 'fractional-expense-1',
                userProfileId: 'profile-auth-user-1',
                type: 'EXPENSE',
                amount: '0.1',
                date: iso,
                accountId: 'a1',
            },
            {
                id: 'fractional-expense-2',
                userProfileId: 'profile-auth-user-1',
                type: 'EXPENSE',
                amount: '0.2',
                date: iso,
                accountId: 'a1',
            },
            {
                id: 'fractional-transfer',
                userProfileId: 'profile-auth-user-1',
                type: 'TRANSFER',
                amount: '0.3',
                date: iso,
                fromAccountId: 'a1',
                toAccountId: 'a2',
            },
        )

        const res = await app.request('/api/v1/summary/monthly?month=2026-06', {
            headers: authHeader(TOKEN_USER_1),
        })
        const body = (await res.json()) as SuccessBody<any>

        expect(body.data.totals.expenseTotal).toBe(0.3)
        expect(body.data.totals.transferTotal).toBe(0.3)
        expect(body.data.totals.netTotal).toBe(-0.3)
    })

    it('Does not include another user transactions', async () => {
        const iso = '2026-06-05T00:00:00.000Z'
        transactions.push({
            id: 'u1',
            userProfileId: 'profile-auth-user-2',
            type: 'EXPENSE',
            amount: 999,
            date: iso,
            accountId: 'a1',
            categoryId: null,
        })
        transactions.push({
            id: 'u2',
            userProfileId: 'profile-auth-user-1',
            type: 'EXPENSE',
            amount: 10,
            date: iso,
            accountId: 'a1',
            categoryId: null,
        })

        const res = await app.request('/api/v1/summary/monthly?month=2026-06', {
            headers: authHeader(TOKEN_USER_1),
        })
        const body = (await res.json()) as SuccessBody<any>
        expect(body.data.totals.transactionCount).toBe(1)
        expect(body.data.totals.expenseTotal).toBe(10)
    })
})
