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

vi.mock('../lib/supabase.js', () => ({
    supabase: { auth: { getUser: vi.fn() } },
}))

vi.mock('../db/prisma.js', () => ({
    prisma: {
        $transaction: vi.fn(),
        $queryRaw: vi.fn(),
        userProfile: { upsert: vi.fn() },
        section: { upsert: vi.fn() },
        category: { upsert: vi.fn() },
        account: { findUnique: vi.fn(), findMany: vi.fn(), upsert: vi.fn() },
        budgetSection: {
            findMany: vi.fn(),
            findFirst: vi.fn(),
            create: vi.fn(),
            update: vi.fn(),
            deleteMany: vi.fn(),
        },
    },
}))

const TOKEN_USER_1 = TEST_AUTH_USER_1.token
const TOKEN_USER_2 = TEST_AUTH_USER_2.token
const profilesByAuthUserId = new Map<string, any>()
let budgetSections: any[] = []
let budgets: any[] = []
let sectionCounter = 1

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
    ;(prisma.budgetSection.findMany as any).mockImplementation(
        async ({ where, orderBy, take, cursor, skip }: any) => {
            let result = budgetSections.filter(
                (section) =>
                    section.userProfileId === where.userProfileId && section.month === where.month,
            )
            if (orderBy?.name === 'asc') {
                result = [...result].sort((a, b) => a.name.localeCompare(b.name))
            }
            if (cursor?.id) {
                const index = result.findIndex((section) => section.id === cursor.id)
                if (index >= 0) result = result.slice(index + (skip ?? 0))
            }
            if (take !== undefined) result = result.slice(0, take)
            return clone(result)
        },
    )
    ;(prisma.budgetSection.findFirst as any).mockImplementation(async ({ where }: any) => {
        const found = budgetSections.find((section) => {
            if (where.id && typeof where.id === 'string' && section.id !== where.id) return false
            if (where.id?.not && section.id === where.id.not) return false
            if (where.userProfileId && section.userProfileId !== where.userProfileId) return false
            if (where.month && section.month !== where.month) return false
            if (where.name && section.name !== where.name) return false
            return true
        })
        return clone(found ?? null)
    })
    ;(prisma.budgetSection.create as any).mockImplementation(async ({ data }: any) => {
        const now = new Date()
        const section = {
            id: `budget-section-${sectionCounter++}`,
            ...data,
            createdAt: now,
            updatedAt: now,
        }
        budgetSections.push(section)
        return clone(section)
    })
    ;(prisma.budgetSection.update as any).mockImplementation(async ({ where, data }: any) => {
        const index = budgetSections.findIndex(
            (section) => section.id === where.id && section.userProfileId === where.userProfileId,
        )
        if (index < 0) throw new Error('Budget section not found')
        budgetSections[index] = {
            ...budgetSections[index],
            ...data,
            updatedAt: new Date(),
        }
        return clone(budgetSections[index])
    })
    ;(prisma.budgetSection.deleteMany as any).mockImplementation(async ({ where }: any) => {
        const index = budgetSections.findIndex(
            (section) =>
                section.id === where.id &&
                section.userProfileId === where.userProfileId &&
                !budgets.some((budget) => budget.budgetSectionId === section.id),
        )
        if (index < 0) return { count: 0 }
        budgetSections.splice(index, 1)
        return { count: 1 }
    })
}

describe('Budget sections API', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        profilesByAuthUserId.clear()
        budgetSections = []
        budgets = []
        sectionCounter = 1
        ;(supabase.auth.getUser as any).mockImplementation(
            createSupabaseGetUserMock(undefined, 'Invalid'),
        )
        configurePrismaMocks()
    })

    it('requires authentication', async () => {
        const getResponse = await app.request(
            'http://localhost/api/v1/budget-sections?month=2026-06',
        )
        const postResponse = await app.request('http://localhost/api/v1/budget-sections', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Essentials', month: '2026-06' }),
        })
        expect(getResponse.status).toBe(401)
        expect(postResponse.status).toBe(401)
    })

    it('validates required and calendar-valid months', async () => {
        const missingMonth = await app.request('http://localhost/api/v1/budget-sections', {
            headers: authHeader(TOKEN_USER_1),
        })
        const invalidMonth = await app.request(
            'http://localhost/api/v1/budget-sections?month=2026-13',
            { headers: authHeader(TOKEN_USER_1) },
        )
        expect(missingMonth.status).toBe(422)
        expect(invalidMonth.status).toBe(422)
    })

    it('lists only the authenticated user sections for the selected month with cursor pagination', async () => {
        budgetSections.push(
            { id: 'b', userProfileId: 'profile-auth-user-1', name: 'B', month: '2026-06' },
            { id: 'a', userProfileId: 'profile-auth-user-1', name: 'A', month: '2026-06' },
            {
                id: 'other-month',
                userProfileId: 'profile-auth-user-1',
                name: 'Other',
                month: '2026-07',
            },
            {
                id: 'other-user',
                userProfileId: 'profile-auth-user-2',
                name: 'Private',
                month: '2026-06',
            },
        )

        const firstPage = await app.request(
            'http://localhost/api/v1/budget-sections?month=2026-06&limit=1',
            { headers: authHeader(TOKEN_USER_1) },
        )
        expect(firstPage.status).toBe(200)
        const firstBody = (await firstPage.json()) as any
        expect(firstBody.data.map((section: any) => section.id)).toEqual(['a'])
        expect(firstBody.nextCursor).toBe('a')

        const secondPage = await app.request(
            `http://localhost/api/v1/budget-sections?month=2026-06&limit=1&cursor=${firstBody.nextCursor}`,
            { headers: authHeader(TOKEN_USER_1) },
        )
        const secondBody = (await secondPage.json()) as any
        expect(secondBody.data.map((section: any) => section.id)).toEqual(['b'])
        expect(secondBody.nextCursor).toBeNull()
    })

    it('creates independent sections and scopes duplicate names by user and month', async () => {
        const create = (userToken: string, month: string) =>
            app.request('http://localhost/api/v1/budget-sections', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...authHeader(userToken) },
                body: JSON.stringify({ name: 'Essentials', month }),
            })

        const first = await create(TOKEN_USER_1, '2026-06')
        expect(first.status).toBe(201)
        const firstBody = (await first.json()) as any
        expect(firstBody.data).toMatchObject({
            userProfileId: 'profile-auth-user-1',
            name: 'Essentials',
            month: '2026-06',
        })

        expect((await create(TOKEN_USER_1, '2026-06')).status).toBe(409)
        expect((await create(TOKEN_USER_1, '2026-07')).status).toBe(201)
        expect((await create(TOKEN_USER_2, '2026-06')).status).toBe(201)
    })

    it('renames only owned sections and rejects duplicate names for that month', async () => {
        budgetSections.push(
            {
                id: 'owned',
                userProfileId: 'profile-auth-user-1',
                name: 'Old name',
                month: '2026-06',
            },
            {
                id: 'duplicate',
                userProfileId: 'profile-auth-user-1',
                name: 'Taken',
                month: '2026-06',
            },
            {
                id: 'foreign',
                userProfileId: 'profile-auth-user-2',
                name: 'Foreign',
                month: '2026-06',
            },
        )
        const foreignBefore = clone(budgetSections.find(({ id }) => id === 'foreign'))

        const rename = (id: string, name: string) =>
            app.request(`http://localhost/api/v1/budget-sections/${id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', ...authHeader(TOKEN_USER_1) },
                body: JSON.stringify({ name }),
            })

        expect((await rename('owned', 'New name')).status).toBe(200)
        expect((await rename('owned', 'Taken')).status).toBe(409)
        const foreignRename = await rename('foreign', 'Changed')
        expect(foreignRename.status).toBe(404)
        expect(await foreignRename.json()).toMatchObject({ error: { code: 'NOT_FOUND' } })

        const foreignDelete = await app.request('http://localhost/api/v1/budget-sections/foreign', {
            method: 'DELETE',
            headers: authHeader(TOKEN_USER_1),
        })
        expect(foreignDelete.status).toBe(404)
        expect(await foreignDelete.json()).toMatchObject({ error: { code: 'NOT_FOUND' } })
        expect(budgetSections.find(({ id }) => id === 'foreign')).toEqual(foreignBefore)

        const ownerList = await app.request(
            'http://localhost/api/v1/budget-sections?month=2026-06',
            { headers: authHeader(TOKEN_USER_2) },
        )
        expect(await ownerList.json()).toMatchObject({
            data: expect.arrayContaining([foreignBefore]),
        })
    })

    it('permanently deletes empty sections but conflicts when budgets reference them', async () => {
        budgetSections.push(
            {
                id: 'empty',
                userProfileId: 'profile-auth-user-1',
                name: 'Empty',
                month: '2026-06',
            },
            {
                id: 'used',
                userProfileId: 'profile-auth-user-1',
                name: 'Used',
                month: '2026-06',
            },
        )
        budgets.push({ budgetSectionId: 'used' })

        const deleteSection = (id: string) =>
            app.request(`http://localhost/api/v1/budget-sections/${id}`, {
                method: 'DELETE',
                headers: authHeader(TOKEN_USER_1),
            })

        expect((await deleteSection('used')).status).toBe(409)
        expect((await deleteSection('empty')).status).toBe(200)
        expect((await deleteSection('empty')).status).toBe(404)
    })
})
