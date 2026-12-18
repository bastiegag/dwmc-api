/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, beforeEach, expect, vi } from 'vitest'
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

vi.mock('../lib/supabase.js', () => ({
    supabase: { auth: { getUser: vi.fn() } },
}))

vi.mock('../db/prisma.js', () => ({
    prisma: {
        $transaction: vi.fn(),
        $queryRaw: vi.fn(),
        userProfile: { upsert: vi.fn() },
        section: { upsert: vi.fn() },
        account: { findUnique: vi.fn(), findMany: vi.fn(), upsert: vi.fn() },
        category: { upsert: vi.fn(), findFirst: vi.fn() },
        budgetSection: { findFirst: vi.fn() },
        budget: {
            findMany: vi.fn(),
            findFirst: vi.fn(),
            create: vi.fn(),
            update: vi.fn(),
            delete: vi.fn(),
        },
        transaction: { groupBy: vi.fn() },
    },
}))

const TOKEN_USER_1 = TEST_AUTH_USER_1.token
const TOKEN_USER_2 = TEST_AUTH_USER_2.token

const profilesByAuthUserId = new Map<string, any>()
let categories: any[] = []
let budgets: any[] = []
let budgetSections: any[] = []
let transactions: any[] = []
let budgetCounter = 1

const configureSupabaseMock = () => {
    ;(supabase.auth.getUser as any).mockImplementation(
        createSupabaseGetUserMock(undefined, 'Invalid'),
    )
}

const configurePrismaMocks = () => {
    ;(prisma.$transaction as any).mockImplementation(async (operation: any) => operation(prisma))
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
    ;(prisma.category.findFirst as any).mockImplementation(async ({ where }: any) => {
        return clone(
            categories.find((c) => c.id === where.id && c.userProfileId === where.userProfileId) ??
                null,
        )
    })
    ;(prisma.budgetSection.findFirst as any).mockImplementation(async ({ where }: any) => {
        return clone(
            budgetSections.find(
                (section) =>
                    section.id === where.id && section.userProfileId === where.userProfileId,
            ) ?? null,
        )
    })
    const withRelations = (budget: any) => ({
        ...budget,
        category: categories.find((category) => category.id === budget.categoryId) ?? null,
        budgetSection: budgetSections.find((section) => section.id === budget.budgetSectionId) ?? {
            id: budget.budgetSectionId ?? 'bs1',
            name: 'Plan',
            month: budget.month,
        },
    })
    ;(prisma.budget.findMany as any).mockImplementation(async ({ where }: any) => {
        let result = budgets.filter((b) => b.userProfileId === where.userProfileId)
        if (where.month) result = result.filter((b) => b.month === where.month)
        if (where.categoryId) result = result.filter((b) => b.categoryId === where.categoryId)
        return clone(result.map(withRelations))
    })
    ;(prisma.budget.findFirst as any).mockImplementation(async ({ where }: any) => {
        if (where.id && where.userProfileId) {
            const b = budgets.find(
                (x) => x.id === where.id && x.userProfileId === where.userProfileId,
            )
            return clone(b ? withRelations(b) : null)
        }
        const b = budgets.find(
            (x) =>
                x.userProfileId === where.userProfileId &&
                x.categoryId === where.categoryId &&
                x.month === where.month,
        )
        return clone(b ?? null)
    })
    ;(prisma.budget.create as any).mockImplementation(async ({ data }: any) => {
        const id = `budget-${budgetCounter++}`
        const b = { id, ...data, createdAt: new Date(), updatedAt: new Date() }
        budgets.push(b)
        return clone(withRelations(b))
    })
    ;(prisma.budget.update as any).mockImplementation(async ({ where, data }: any) => {
        const idx = budgets.findIndex(
            (b) => b.id === where.id && b.userProfileId === where.userProfileId,
        )
        if (idx < 0) throw new Error('Not found')
        const current = budgets[idx]
        const next = { ...current, ...(data as any), updatedAt: new Date() }
        budgets[idx] = next
        return clone(withRelations(next))
    })
    ;(prisma.budget.delete as any).mockImplementation(async ({ where }: any) => {
        const index = budgets.findIndex(
            (budget) => budget.id === where.id && budget.userProfileId === where.userProfileId,
        )
        if (index < 0) throw new Error('Not found')
        return clone(withRelations(budgets.splice(index, 1)[0]))
    })
    ;(prisma.transaction.groupBy as any).mockImplementation(async ({ where }: any) => {
        let list = transactions.filter((t) => t.userProfileId === where.userProfileId)
        if (where.type) list = list.filter((t) => t.type === where.type)
        if (where.date) {
            const gte = where.date.gte
            const lt = where.date.lt
            if (gte) list = list.filter((t) => new Date(t.date) >= new Date(gte))
            if (lt) list = list.filter((t) => new Date(t.date) < new Date(lt))
        }
        list = list.filter((t) => t.categoryId)
        const grouped: any = {}
        for (const t of list) {
            const key = t.categoryId
            if (!grouped[key]) grouped[key] = { sum: 0, count: 0 }
            grouped[key].sum += Number(t.amount)
            grouped[key].count += 1
        }
        return Object.keys(grouped).map((k) => ({
            categoryId: k,
            _sum: { amount: grouped[k].sum },
            _count: { id: grouped[k].count },
        }))
    })
}

describe('Budgets API', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        profilesByAuthUserId.clear()
        categories = []
        budgets = []
        budgetSections = [
            {
                id: 'bs1',
                userProfileId: 'profile-auth-user-1',
                name: 'Plan',
                month: '2026-06',
            },
        ]
        transactions = []
        budgetCounter = 1

        configureSupabaseMock()
        configurePrismaMocks()
    })

    it('GET /api/v1/budgets without token returns 401', async () => {
        const res = await app.request('http://localhost/api/v1/budgets')
        expect(res.status).toBe(401)
    })

    it('POST /api/v1/budgets without token returns 401', async () => {
        const res = await app.request('http://localhost/api/v1/budgets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ categoryId: 'c1', month: '2026-06', amount: 100 }),
        })
        expect(res.status).toBe(401)
    })

    it('Creating a budget validates required fields', async () => {
        const res = await app.request('http://localhost/api/v1/budgets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeader(TOKEN_USER_1) },
            body: JSON.stringify({ month: '2026-06', amount: 100 }),
        })
        expect(res.status).toBe(422)
    })

    it('Creating a budget validates month format', async () => {
        const res = await app.request('http://localhost/api/v1/budgets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeader(TOKEN_USER_1) },
            body: JSON.stringify({
                categoryId: 'c1',
                budgetSectionId: 'bs1',
                month: '06-2026',
                amount: 100,
            }),
        })
        expect(res.status).toBe(422)
    })

    it('Creating a budget rejects calendar-invalid months', async () => {
        const res = await app.request('http://localhost/api/v1/budgets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeader(TOKEN_USER_1) },
            body: JSON.stringify({
                categoryId: 'c1',
                budgetSectionId: 'bs1',
                month: '2026-13',
                amount: 100,
            }),
        })
        expect(res.status).toBe(422)
    })

    it('Creating a budget rejects negative amount', async () => {
        const res = await app.request('http://localhost/api/v1/budgets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeader(TOKEN_USER_1) },
            body: JSON.stringify({
                categoryId: 'c1',
                budgetSectionId: 'bs1',
                month: '2026-06',
                amount: -10,
            }),
        })
        expect(res.status).toBe(422)
    })

    it('Creating a budget requires a budget section from the same user and month', async () => {
        categories.push({
            id: 'cat-owned',
            userProfileId: 'profile-auth-user-1',
            name: 'Groceries',
            icon: 'i',
            sectionId: 'category-section',
            section: { id: 'category-section', name: 'Original category section', color: '#000' },
        })
        budgetSections.push(
            {
                id: 'bs-other-month',
                userProfileId: 'profile-auth-user-1',
                name: 'Other month',
                month: '2026-07',
            },
            {
                id: 'bs-other-user',
                userProfileId: 'profile-auth-user-2',
                name: 'Other user',
                month: '2026-06',
            },
        )

        const crossMonth = await app.request('http://localhost/api/v1/budgets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeader(TOKEN_USER_1) },
            body: JSON.stringify({
                categoryId: 'cat-owned',
                budgetSectionId: 'bs-other-month',
                month: '2026-06',
                amount: 100,
            }),
        })
        expect(crossMonth.status).toBe(422)

        const crossUser = await app.request('http://localhost/api/v1/budgets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeader(TOKEN_USER_1) },
            body: JSON.stringify({
                categoryId: 'cat-owned',
                budgetSectionId: 'bs-other-user',
                month: '2026-06',
                amount: 100,
            }),
        })
        expect(crossUser.status).toBe(404)
    })

    it('Creating a budget preserves original category section metadata', async () => {
        categories.push({
            id: 'cat-owned',
            userProfileId: 'profile-auth-user-1',
            name: 'Groceries',
            icon: 'cart',
            sectionId: 'category-section',
            section: { id: 'category-section', name: 'Original category section', color: '#000' },
        })

        const res = await app.request('http://localhost/api/v1/budgets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeader(TOKEN_USER_1) },
            body: JSON.stringify({
                categoryId: 'cat-owned',
                budgetSectionId: 'bs1',
                month: '2026-06',
                amount: 100,
            }),
        })

        expect(res.status).toBe(201)
        const body = (await res.json()) as any
        expect(body.data).toMatchObject({
            budgetSectionId: 'bs1',
            budgetSection: { id: 'bs1', name: 'Plan', month: '2026-06' },
            category: {
                id: 'cat-owned',
                section: { id: 'category-section', name: 'Original category section' },
            },
        })
    })

    it('Creating a budget validates category ownership', async () => {
        const res = await app.request('http://localhost/api/v1/budgets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeader(TOKEN_USER_1) },
            body: JSON.stringify({
                categoryId: 'nonexistent',
                budgetSectionId: 'bs1',
                month: '2026-06',
                amount: 100,
            }),
        })
        expect(res.status).toBe(404)
    })

    it('Creating a duplicate budget for the same category and month returns 409', async () => {
        budgetSections.push({
            id: 'bs2',
            userProfileId: 'profile-auth-user-1',
            name: 'Another plan',
            month: '2026-06',
        })
        categories.push({
            id: 'cat1',
            userProfileId: 'profile-auth-user-1',
            name: 'Groceries',
            icon: 'i',
            sectionId: 's1',
            section: { id: 's1', name: 'Food', color: '#000' },
        })
        budgets.push({
            id: 'b1',
            userProfileId: 'profile-auth-user-1',
            categoryId: 'cat1',
            month: '2026-06',
            amount: 200,
            createdAt: new Date(),
            updatedAt: new Date(),
        })

        const res = await app.request('http://localhost/api/v1/budgets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeader(TOKEN_USER_1) },
            body: JSON.stringify({
                categoryId: 'cat1',
                budgetSectionId: 'bs2',
                month: '2026-06',
                amount: 100,
            }),
        })
        expect(res.status).toBe(409)
    })

    it('Listing budgets only returns budgets for the authenticated user', async () => {
        categories.push({
            id: 'catA',
            userProfileId: 'profile-auth-user-1',
            name: 'A',
            icon: 'i',
            sectionId: 's1',
            section: { id: 's1', name: 'One', color: '#111' },
        })
        categories.push({
            id: 'catB',
            userProfileId: 'profile-auth-user-2',
            name: 'B',
            icon: 'i',
            sectionId: 's2',
            section: { id: 's2', name: 'Two', color: '#222' },
        })
        budgets.push({
            id: 'b1',
            userProfileId: 'profile-auth-user-1',
            categoryId: 'catA',
            month: '2026-06',
            amount: 100,
            createdAt: new Date(),
            updatedAt: new Date(),
        })
        budgets.push({
            id: 'b2',
            userProfileId: 'profile-auth-user-2',
            categoryId: 'catB',
            month: '2026-06',
            amount: 300,
            createdAt: new Date(),
            updatedAt: new Date(),
        })

        const res = await app.request('http://localhost/api/v1/budgets?month=2026-06', {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(res.status).toBe(200)
        const body = (await res.json()) as any
        expect(body.data.length).toBe(1)
        expect(body.data[0].category.id).toBe('catA')
    })

    it('Listing budgets defaults to the current month when month is not provided', async () => {
        const now = new Date()
        const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`
        categories.push({
            id: 'c2',
            userProfileId: 'profile-auth-user-1',
            name: 'X',
            icon: 'i',
            sectionId: 's1',
            section: { id: 's1', name: 'One', color: '#111' },
        })
        budgets.push({
            id: 'bcur',
            userProfileId: 'profile-auth-user-1',
            categoryId: 'c2',
            month,
            amount: 50,
            createdAt: new Date(),
            updatedAt: new Date(),
        })

        const res = await app.request('http://localhost/api/v1/budgets', {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(res.status).toBe(200)
        const body = (await res.json()) as any
        expect(body.data.some((b: any) => b.id === 'bcur')).toBe(true)
    })

    it('Listing budgets filters by categoryId', async () => {
        categories.push({
            id: 'c3',
            userProfileId: 'profile-auth-user-1',
            name: 'Y',
            icon: 'i',
            sectionId: 's1',
            section: { id: 's1', name: 'One', color: '#111' },
        })
        budgets.push({
            id: 'b3',
            userProfileId: 'profile-auth-user-1',
            categoryId: 'c3',
            month: '2026-06',
            amount: 75,
            createdAt: new Date(),
            updatedAt: new Date(),
        })

        const res = await app.request(
            'http://localhost/api/v1/budgets?month=2026-06&categoryId=c3',
            { headers: authHeader(TOKEN_USER_1) },
        )
        expect(res.status).toBe(200)
        const body = (await res.json()) as any
        expect(body.data.length).toBe(1)
        expect(body.data[0].category.id).toBe('c3')
    })

    it('Listing budgets includes stored budgets and rejects the removed includeArchived filter', async () => {
        categories.push({
            id: 'c4',
            userProfileId: 'profile-auth-user-1',
            name: 'Z',
            icon: 'i',
            sectionId: 's1',
            section: { id: 's1', name: 'One', color: '#111' },
        })
        budgets.push({
            id: 'b4',
            userProfileId: 'profile-auth-user-1',
            categoryId: 'c4',
            month: '2026-06',
            amount: 10,
            createdAt: new Date(),
            updatedAt: new Date(),
        })

        const res1 = await app.request('http://localhost/api/v1/budgets?month=2026-06', {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(res1.status).toBe(200)
        const body1 = (await res1.json()) as any
        expect(body1.data.find((b: any) => b.id === 'b4')).toBeDefined()

        const res2 = await app.request(
            'http://localhost/api/v1/budgets?month=2026-06&includeArchived=true',
            { headers: authHeader(TOKEN_USER_1) },
        )
        expect(res2.status).toBe(422)
    })

    it("GET /api/v1/budgets/:id returns 404 for another user's budget", async () => {
        categories.push({
            id: 'cX',
            userProfileId: 'profile-auth-user-2',
            name: 'Private category',
            icon: 'lock',
            sectionId: 'sX',
            section: { id: 'sX', name: 'Private section', color: '#222' },
        })
        budgetSections.push({
            id: 'bs-user-2',
            userProfileId: 'profile-auth-user-2',
            name: 'Private plan',
            month: '2026-06',
        })
        budgets.push({
            id: 'bX',
            userProfileId: 'profile-auth-user-2',
            categoryId: 'cX',
            budgetSectionId: 'bs-user-2',
            month: '2026-06',
            amount: 20,
            createdAt: new Date(),
            updatedAt: new Date(),
        })
        const before = budgets.map((budget) => ({ ...budget }))

        const res = await app.request('http://localhost/api/v1/budgets/bX', {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(res.status).toBe(404)

        const update = await app.request('http://localhost/api/v1/budgets/bX', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', ...authHeader(TOKEN_USER_1) },
            body: JSON.stringify({ amount: 99, budgetSectionId: 'bs1' }),
        })
        expect(update.status).toBe(404)
        expect(await update.json()).toMatchObject({ error: { code: 'NOT_FOUND' } })

        const deletion = await app.request('http://localhost/api/v1/budgets/bX', {
            method: 'DELETE',
            headers: authHeader(TOKEN_USER_1),
        })
        expect(deletion.status).toBe(404)
        expect(await deletion.json()).toMatchObject({ error: { code: 'NOT_FOUND' } })
        expect(budgets).toEqual(before)

        const ownerRead = await app.request('http://localhost/api/v1/budgets/bX', {
            headers: authHeader(TOKEN_USER_2),
        })
        expect(ownerRead.status).toBe(200)
        expect(await ownerRead.json()).toMatchObject({
            data: {
                id: 'bX',
                amount: 20,
                budgetSectionId: 'bs-user-2',
                category: { id: 'cX' },
            },
        })
    })

    it('PATCH /api/v1/budgets/:id updates only the authenticated user budget', async () => {
        budgetSections.push({
            id: 'bs2',
            userProfileId: 'profile-auth-user-1',
            name: 'Another plan',
            month: '2026-06',
        })
        categories.push({
            id: 'c5',
            userProfileId: 'profile-auth-user-1',
            name: 'P',
            icon: 'i',
            sectionId: 's1',
            section: { id: 's1', name: 'One', color: '#111' },
        })
        budgets.push({
            id: 'b5',
            userProfileId: 'profile-auth-user-1',
            categoryId: 'c5',
            month: '2026-06',
            amount: 100,
            createdAt: new Date(),
            updatedAt: new Date(),
        })

        const res = await app.request('http://localhost/api/v1/budgets/b5', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', ...authHeader(TOKEN_USER_1) },
            body: JSON.stringify({
                amount: 150,
                budgetSectionId: 'bs2',
            }),
        })
        expect(res.status).toBe(200)
        const body = (await res.json()) as any
        expect(body.data).toMatchObject({
            amount: 150,
            month: '2026-06',
            budgetSectionId: 'bs2',
            budgetSection: { id: 'bs2', name: 'Another plan', month: '2026-06' },
        })
    })

    it('PATCH validates category ownership when changing categoryId', async () => {
        categories.push({
            id: 'c6',
            userProfileId: 'profile-auth-user-1',
            name: 'Q',
            icon: 'i',
            sectionId: 's1',
            section: { id: 's1', name: 'One', color: '#111' },
        })
        categories.push({
            id: 'c7',
            userProfileId: 'profile-auth-user-2',
            name: 'R',
            icon: 'i',
            sectionId: 's2',
            section: { id: 's2', name: 'Two', color: '#222' },
        })
        budgets.push({
            id: 'b6',
            userProfileId: 'profile-auth-user-1',
            categoryId: 'c6',
            budgetSectionId: 'bs1',
            month: '2026-06',
            amount: 50,
            createdAt: new Date(),
            updatedAt: new Date(),
        })
        budgetSections.push({
            id: 'bs-foreign',
            userProfileId: 'profile-auth-user-2',
            name: 'Foreign plan',
            month: '2026-06',
        })
        const before = { ...budgets[0] }

        const res = await app.request('http://localhost/api/v1/budgets/b6', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', ...authHeader(TOKEN_USER_1) },
            body: JSON.stringify({ categoryId: 'c7' }),
        })
        expect(res.status).toBe(404)
        expect(budgets[0]).toEqual(before)

        const foreignSectionUpdate = await app.request('http://localhost/api/v1/budgets/b6', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', ...authHeader(TOKEN_USER_1) },
            body: JSON.stringify({ budgetSectionId: 'bs-foreign' }),
        })
        expect(foreignSectionUpdate.status).toBe(404)
        expect(await foreignSectionUpdate.json()).toMatchObject({
            error: { code: 'NOT_FOUND' },
        })
        expect(budgets[0]).toEqual(before)
    })

    it('PATCH rejects attempts to change a budget month', async () => {
        budgets.push({
            id: 'fixed-month',
            userProfileId: 'profile-auth-user-1',
            categoryId: 'category-fixed-month',
            budgetSectionId: 'bs1',
            month: '2026-06',
            amount: 20,
            createdAt: new Date(),
            updatedAt: new Date(),
        })

        const res = await app.request('http://localhost/api/v1/budgets/fixed-month', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', ...authHeader(TOKEN_USER_1) },
            body: JSON.stringify({ month: '2026-07', amount: 25 }),
        })

        expect(res.status).toBe(422)
        expect(budgets[0]?.month).toBe('2026-06')
    })

    it('PATCH prevents duplicate categories across sections and ignores month changes', async () => {
        categories.push({
            id: 'c8',
            userProfileId: 'profile-auth-user-1',
            name: 'S',
            icon: 'i',
            sectionId: 's1',
            section: { id: 's1', name: 'One', color: '#111' },
        })
        budgets.push({
            id: 'b7',
            userProfileId: 'profile-auth-user-1',
            categoryId: 'c8',
            month: '2026-06',
            amount: 20,
            createdAt: new Date(),
            updatedAt: new Date(),
        })
        budgets.push({
            id: 'b8',
            userProfileId: 'profile-auth-user-1',
            categoryId: 'c9',
            month: '2026-06',
            amount: 30,
            createdAt: new Date(),
            updatedAt: new Date(),
        })

        const res = await app.request('http://localhost/api/v1/budgets/b8', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', ...authHeader(TOKEN_USER_1) },
            body: JSON.stringify({
                categoryId: 'c8',
                budgetSectionId: 'bs1',
            }),
        })
        expect(res.status).toBe(409)
    })

    it('DELETE /api/v1/budgets/:id permanently deletes the budget', async () => {
        categories.push({
            id: 'c10',
            userProfileId: 'profile-auth-user-1',
            name: 'T',
            icon: 'i',
            sectionId: 's1',
            section: { id: 's1', name: 'One', color: '#111' },
        })
        budgets.push({
            id: 'b9',
            userProfileId: 'profile-auth-user-1',
            categoryId: 'c10',
            month: '2026-06',
            amount: 200,
            createdAt: new Date(),
            updatedAt: new Date(),
        })

        const res = await app.request('http://localhost/api/v1/budgets/b9', {
            method: 'DELETE',
            headers: authHeader(TOKEN_USER_1),
        })
        expect(res.status).toBe(200)
        const body = (await res.json()) as any
        expect(body.data.id).toBe('b9')
        expect(budgets.some((budget) => budget.id === 'b9')).toBe(false)
        expect(
            (
                await app.request('http://localhost/api/v1/budgets/b9', {
                    method: 'DELETE',
                    headers: authHeader(TOKEN_USER_1),
                })
            ).status,
        ).toBe(404)
    })

    it('spent is calculated from EXPENSE transactions only and excludes other-user/other-types', async () => {
        categories.push({
            id: 'cat-exp',
            userProfileId: 'profile-auth-user-1',
            name: 'Exp',
            icon: 'i',
            sectionId: 's1',
            section: { id: 's1', name: 'One', color: '#111' },
        })
        budgets.push({
            id: 'b-exp',
            userProfileId: 'profile-auth-user-1',
            categoryId: 'cat-exp',
            month: '2026-06',
            amount: 500,
            createdAt: new Date(),
            updatedAt: new Date(),
        })

        transactions.push({
            id: 't1',
            userProfileId: 'profile-auth-user-1',
            categoryId: 'cat-exp',
            type: 'EXPENSE',
            amount: 100,
            date: new Date(Date.UTC(2026, 5, 5)).toISOString(),
        })
        transactions.push({
            id: 't2',
            userProfileId: 'profile-auth-user-1',
            categoryId: 'cat-exp',
            type: 'EXPENSE',
            amount: 150,
            date: new Date(Date.UTC(2026, 5, 10)).toISOString(),
        })
        transactions.push({
            id: 't3',
            userProfileId: 'profile-auth-user-1',
            categoryId: 'cat-exp',
            type: 'EXPENSE',
            amount: 50,
            date: new Date(Date.UTC(2026, 5, 20)).toISOString(),
        })
        transactions.push({
            id: 't5',
            userProfileId: 'profile-auth-user-2',
            categoryId: 'cat-exp',
            type: 'EXPENSE',
            amount: 200,
            date: new Date(Date.UTC(2026, 5, 15)).toISOString(),
        })
        transactions.push({
            id: 't6',
            userProfileId: 'profile-auth-user-1',
            categoryId: 'cat-exp',
            type: 'INCOME',
            amount: 1000,
            date: new Date(Date.UTC(2026, 5, 12)).toISOString(),
        })
        transactions.push({
            id: 't7',
            userProfileId: 'profile-auth-user-1',
            categoryId: 'cat-exp',
            type: 'TRANSFER',
            amount: 100,
            date: new Date(Date.UTC(2026, 5, 13)).toISOString(),
        })
        const res = await app.request('http://localhost/api/v1/budgets?month=2026-06', {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(res.status).toBe(200)
        const body = (await res.json()) as any
        const b = body.data.find((x: any) => x.id === 'b-exp')
        expect(b.spent).toBe(300)
        expect(b.transactionCount).toBe(3)
        expect(b.remaining).toBe(200)
        expect(b.isOverBudget).toBe(false)
    })

    it('progress handles amount 0 safely and isOverBudget true when spent > amount', async () => {
        categories.push({
            id: 'cat-zero',
            userProfileId: 'profile-auth-user-1',
            name: 'Zero',
            icon: 'i',
            sectionId: 's1',
            section: { id: 's1', name: 'One', color: '#111' },
        })
        budgets.push({
            id: 'b-zero',
            userProfileId: 'profile-auth-user-1',
            categoryId: 'cat-zero',
            month: '2026-06',
            amount: 0,
            createdAt: new Date(),
            updatedAt: new Date(),
        })

        transactions.push({
            id: 'tz1',
            userProfileId: 'profile-auth-user-1',
            categoryId: 'cat-zero',
            type: 'EXPENSE',
            amount: 10,
            date: new Date(Date.UTC(2026, 5, 2)).toISOString(),
        })

        const res = await app.request('http://localhost/api/v1/budgets?month=2026-06', {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(res.status).toBe(200)
        const body = (await res.json()) as any
        const b = body.data.find((x: any) => x.id === 'b-zero')
        expect(b.spent).toBe(10)
        expect(b.progress).toBe(100)
        expect(b.isOverBudget).toBe(true)
    })

    it('calculates fractional expense totals with exact cents', async () => {
        categories.push({
            id: 'cat-fractional',
            userProfileId: 'profile-auth-user-1',
            name: 'Fractional',
            icon: 'i',
            sectionId: 's1',
            section: { id: 's1', name: 'One', color: '#111' },
        })
        budgets.push({
            id: 'b-fractional',
            userProfileId: 'profile-auth-user-1',
            categoryId: 'cat-fractional',
            month: '2026-06',
            amount: 1,
            createdAt: new Date(),
            updatedAt: new Date(),
        })
        transactions.push(
            {
                id: 'tf1',
                userProfileId: 'profile-auth-user-1',
                categoryId: 'cat-fractional',
                type: 'EXPENSE',
                amount: '0.1',
                date: new Date(Date.UTC(2026, 5, 2)).toISOString(),
            },
            {
                id: 'tf2',
                userProfileId: 'profile-auth-user-1',
                categoryId: 'cat-fractional',
                type: 'EXPENSE',
                amount: '0.2',
                date: new Date(Date.UTC(2026, 5, 3)).toISOString(),
            },
        )

        const res = await app.request('http://localhost/api/v1/budgets?month=2026-06', {
            headers: authHeader(TOKEN_USER_1),
        })
        const body = (await res.json()) as any
        const budget = body.data.find((item: any) => item.id === 'b-fractional')

        expect(budget.spent).toBe(0.3)
        expect(budget.remaining).toBe(0.7)
        expect(budget.progress).toBe(30)
    })
})
