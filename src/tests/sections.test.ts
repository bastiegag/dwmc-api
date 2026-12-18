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
type PaginatedBody<T> = { data: T[]; nextCursor: string | null }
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
        $transaction: vi.fn(),
        $queryRaw: vi.fn(),
        userProfile: {
            upsert: vi.fn(),
        },
        section: {
            upsert: vi.fn(),
            findMany: vi.fn(),
            findFirst: vi.fn(),
            create: vi.fn(),
            update: vi.fn(),
            updateMany: vi.fn(),
            delete: vi.fn(),
        },
        category: {
            upsert: vi.fn(),
            findMany: vi.fn(),
            findFirst: vi.fn(),
            create: vi.fn(),
            update: vi.fn(),
            updateMany: vi.fn(),
        },
        account: { findUnique: vi.fn(), findMany: vi.fn(), upsert: vi.fn() },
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

type Section = {
    id: string
    userProfileId: string
    name: string
    color: string
    systemKey: string | null
    createdAt: Date
    updatedAt: Date
}

type Category = {
    id: string
    userProfileId: string
    sectionId: string
    name: string
    icon: string
    systemKey: string | null
    createdAt: Date
    updatedAt: Date
}

const TOKEN_USER_1 = TEST_AUTH_USER_1.token
const TOKEN_USER_2 = TEST_AUTH_USER_2.token

const profilesByAuthUserId = new Map<string, Profile>()
let sections: Section[] = []
let categories: Category[] = []
let defaultSection: Section
let sectionCounter = 1
let categoryCounter = 1

/* eslint-disable @typescript-eslint/no-explicit-any -- Vitest/Prisma mock interop */
const configureSupabaseMock = () => {
    ;(supabase.auth.getUser as any).mockImplementation(
        createSupabaseGetUserMock(undefined, 'Invalid JWT'),
    )
}

const configurePrismaMocks = () => {
    ;(prisma.$transaction as any).mockImplementation(async (callback: any) => {
        const sectionsBeforeTransaction = clone(sections)
        const categoriesBeforeTransaction = clone(categories)

        try {
            return await callback(prisma)
        } catch (error) {
            sections = sectionsBeforeTransaction
            categories = categoriesBeforeTransaction
            throw error
        }
    })
    ;(prisma.section.upsert as any).mockResolvedValue({ id: 'default-other' })
    ;(prisma.category.upsert as any).mockResolvedValue({})
    ;(prisma.account.findUnique as any).mockResolvedValue(null)
    ;(prisma.account.findMany as any).mockResolvedValue([])
    ;(prisma.account.upsert as any).mockResolvedValue({})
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
    ;(prisma.section.findMany as any).mockImplementation(
        async ({ where, include, orderBy, take, cursor, skip }: any) => {
            let result = sections.filter((section) => section.userProfileId === where.userProfileId)

            if (orderBy?.name === 'asc') {
                result = [...result].sort((a, b) => a.name.localeCompare(b.name))
            }

            if (cursor?.id) {
                const idx = result.findIndex((item) => item.id === cursor.id)
                if (idx >= 0) {
                    result = result.slice(idx + (skip ?? 0))
                }
            }

            if (take !== undefined) {
                result = result.slice(0, take)
            }

            if (!include?.categories) {
                return clone(result)
            }

            return clone(
                result.map((section) => {
                    let nested = categories.filter((category) => category.sectionId === section.id)
                    if (include.categories.orderBy?.name === 'asc') {
                        nested = [...nested].sort((a, b) => a.name.localeCompare(b.name))
                    }

                    return { ...section, categories: nested }
                }),
            )
        },
    )
    ;(prisma.section.findFirst as any).mockImplementation(async ({ where, include }: any) => {
        if (where.systemKey === 'OTHER') {
            return clone({ ...defaultSection, userProfileId: where.userProfileId })
        }
        if (where.id === 'default-other' && where.userProfileId === defaultSection.userProfileId) {
            return clone(defaultSection)
        }
        const result = sections.filter((section) => {
            if (where.id?.not && section.id === where.id.not) {
                return false
            }
            if (where.id && !where.id.not && section.id !== where.id) {
                return false
            }
            if (where.userProfileId && section.userProfileId !== where.userProfileId) {
                return false
            }
            if (where.name && section.name !== where.name) {
                return false
            }
            if (where.id?.not && section.id === where.id.not) {
                return false
            }
            return true
        })

        const found = result[0]
        if (!found) {
            return null
        }

        if (!include?.categories) {
            return clone(found)
        }

        const nested = categories.filter((category) => category.sectionId === found.id)

        return clone({ ...found, categories: nested })
    })
    ;(prisma.section.create as any).mockImplementation(async ({ data }: any) => {
        const now = new Date()
        const section: Section = {
            id: `section-${sectionCounter++}`,
            userProfileId: data.userProfileId,
            name: data.name,
            color: data.color,
            systemKey: null,
            createdAt: now,
            updatedAt: now,
        }

        sections.push(section)
        return clone(section)
    })
    ;(prisma.section.update as any).mockImplementation(async ({ where, data }: any) => {
        if (where.id === 'default-other' && where.userProfileId === defaultSection.userProfileId) {
            defaultSection = {
                ...defaultSection,
                ...(data.name !== undefined ? { name: data.name } : {}),
                ...(data.color !== undefined ? { color: data.color } : {}),
                updatedAt: new Date(),
            }
            return clone(defaultSection)
        }
        const index = sections.findIndex((section) => section.id === where.id)
        if (index < 0) {
            throw new Error('Section not found')
        }

        const current = sections[index] as Section
        const next = {
            ...current,
            ...(data.name !== undefined ? { name: data.name } : {}),
            ...(data.color !== undefined ? { color: data.color } : {}),
            updatedAt: new Date(),
        }

        sections[index] = next
        return clone(next)
    })
    ;(prisma.section.delete as any).mockImplementation(async ({ where }: any) => {
        const index = sections.findIndex(
            (section) => section.id === where.id && section.userProfileId === where.userProfileId,
        )
        if (index < 0) throw new Error('Section not found')
        return clone(sections.splice(index, 1)[0])
    })
    ;(prisma.category.update as any).mockImplementation(async ({ where, data }: any) => {
        const index = categories.findIndex((category) => category.id === where.id)
        if (index < 0) throw new Error('Category not found')
        const next = { ...categories[index], ...data, updatedAt: new Date() }
        categories[index] = next
        return clone(next)
    })
    ;(prisma.category.findMany as any).mockImplementation(async ({ where, orderBy }: any) => {
        let result = categories.filter(
            (category) =>
                category.userProfileId === where.userProfileId &&
                (!where.sectionId || category.sectionId === where.sectionId),
        )
        if (orderBy?.name === 'asc') {
            result = [...result].sort((a, b) => a.name.localeCompare(b.name))
        }
        return clone(result)
    })
}
/* eslint-enable @typescript-eslint/no-explicit-any */

describe('Sections API', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        profilesByAuthUserId.clear()
        sections = []
        categories = []
        defaultSection = {
            id: 'default-other',
            userProfileId: 'profile-auth-user-1',
            name: 'Other',
            color: 'secondary',
            systemKey: 'OTHER',
            createdAt: new Date(),
            updatedAt: new Date(),
        }
        sectionCounter = 1
        categoryCounter = 1

        configureSupabaseMock()
        configurePrismaMocks()
    })

    it('GET /api/v1/sections without token returns 401', async () => {
        const res = await app.request('/api/v1/sections')
        expect(res.status).toBe(401)
    })

    it('POST /api/v1/sections without token returns 401', async () => {
        const res = await app.request('/api/v1/sections', { method: 'POST' })
        expect(res.status).toBe(401)
    })

    it('creating a section validates required fields', async () => {
        const res = await app.request('/api/v1/sections', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: '', color: '' }),
        })

        expect(res.status).toBe(422)
        const body = (await res.json()) as ErrorBody
        expect(body.error.code).toBe('VALIDATION_ERROR')
    })

    it('creating a section trims the name', async () => {
        const res = await app.request('/api/v1/sections', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: '  Food  ', color: '#22c55e' }),
        })

        expect(res.status).toBe(201)
        const body = (await res.json()) as SuccessBody<Section>
        expect(body.data.name).toBe('Food')
    })

    it('creating a duplicate section for the same user returns 409', async () => {
        await app.request('/api/v1/sections', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Food', color: '#22c55e' }),
        })

        const res = await app.request('/api/v1/sections', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Food', color: '#3b82f6' }),
        })

        expect(res.status).toBe(409)
        const body = (await res.json()) as ErrorBody
        expect(body.error.code).toBe('CONFLICT')
    })

    it('listing sections only returns sections for the authenticated user', async () => {
        await app.request('/api/v1/sections', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Food', color: '#22c55e' }),
        })

        await app.request('/api/v1/sections', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_2),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Home', color: '#3b82f6' }),
        })

        const res = await app.request('/api/v1/sections', {
            headers: authHeader(TOKEN_USER_1),
        })

        expect(res.status).toBe(200)
        const body = (await res.json()) as PaginatedBody<Section>
        expect(body.data).toHaveLength(1)
        expect(body.data[0]!.name).toBe('Food')
    })

    it("GET /api/v1/sections/:id returns 404 for another user's section", async () => {
        const createRes = await app.request('/api/v1/sections', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_2),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Home', color: '#3b82f6' }),
        })
        const created = (await createRes.json()) as SuccessBody<Section>

        const res = await app.request(`/api/v1/sections/${created.data.id}`, {
            headers: authHeader(TOKEN_USER_1),
        })

        expect(res.status).toBe(404)
    })

    it('rejects cross-user section updates and deletes without changing state', async () => {
        const createRes = await app.request('/api/v1/sections', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_2),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Private section', color: '#3b82f6' }),
        })
        const created = (await createRes.json()) as SuccessBody<Section>
        const before = sections.map((section) => ({ ...section }))

        const update = await app.request(`/api/v1/sections/${created.data.id}`, {
            method: 'PATCH',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Unauthorized rename', color: '#22c55e' }),
        })
        expect(update.status).toBe(404)
        expect(((await update.json()) as ErrorBody).error.code).toBe('NOT_FOUND')

        const deletion = await app.request(`/api/v1/sections/${created.data.id}`, {
            method: 'DELETE',
            headers: authHeader(TOKEN_USER_1),
        })
        expect(deletion.status).toBe(404)
        expect(((await deletion.json()) as ErrorBody).error.code).toBe('NOT_FOUND')
        expect(sections).toEqual(before)

        const ownerRead = await app.request(`/api/v1/sections/${created.data.id}`, {
            headers: authHeader(TOKEN_USER_2),
        })
        expect(ownerRead.status).toBe(200)
        expect(((await ownerRead.json()) as SuccessBody<Section>).data).toMatchObject({
            id: created.data.id,
            userProfileId: 'profile-auth-user-2',
            name: 'Private section',
            color: '#3b82f6',
        })
    })

    it("PATCH /api/v1/sections/:id updates only the authenticated user's section", async () => {
        const createRes = await app.request('/api/v1/sections', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Food', color: '#22c55e' }),
        })
        const created = (await createRes.json()) as SuccessBody<Section>

        const res = await app.request(`/api/v1/sections/${created.data.id}`, {
            method: 'PATCH',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Food Updated' }),
        })

        expect(res.status).toBe(200)
        const body = (await res.json()) as SuccessBody<Section>
        expect(body.data.name).toBe('Food Updated')

        const otherUserRes = await app.request(`/api/v1/sections/${created.data.id}`, {
            method: 'PATCH',
            headers: {
                ...authHeader(TOKEN_USER_2),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Not Allowed' }),
        })
        expect(otherUserRes.status).toBe(404)
    })

    it('PATCH /api/v1/sections/:id updates the protected default without changing its identity', async () => {
        await app.request('/api/v1/sections', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Existing', color: '#3b82f6' }),
        })

        const res = await app.request('/api/v1/sections/default-other', {
            method: 'PATCH',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'General', color: '#22c55e' }),
        })

        expect(res.status).toBe(200)
        const body = (await res.json()) as SuccessBody<Section & { isSystem: boolean }>
        expect(body.data).toMatchObject({
            id: 'default-other',
            name: 'General',
            color: '#22c55e',
            isSystem: true,
        })

        await app.request('/api/v1/sections', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'General', color: '#3b82f6' }),
        })

        const duplicate = await app.request('/api/v1/sections/default-other', {
            method: 'PATCH',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'General' }),
        })
        expect(duplicate.status).toBe(409)

        const forbiddenMetadata = await app.request('/api/v1/sections/default-other', {
            method: 'PATCH',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                id: 'other-id',
                userProfileId: 'other-profile',
                systemKey: 'OTHER',
                isSystem: false,
            }),
        })
        expect(forbiddenMetadata.status).toBe(422)

        const otherUserRes = await app.request('/api/v1/sections/default-other', {
            method: 'PATCH',
            headers: {
                ...authHeader(TOKEN_USER_2),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Not Allowed' }),
        })
        expect(otherUserRes.status).toBe(404)

        const deletion = await app.request('/api/v1/sections/default-other', {
            method: 'DELETE',
            headers: authHeader(TOKEN_USER_1),
        })
        expect(deletion.status).toBe(409)
    })

    it('DELETE /api/v1/sections/:id permanently deletes and rehomes categories', async () => {
        const createRes = await app.request('/api/v1/sections', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Food', color: '#22c55e' }),
        })
        const created = (await createRes.json()) as SuccessBody<Section>
        const profile = profilesByAuthUserId.get('auth-user-1')
        if (!profile) throw new Error('Missing profile')
        categories.push(
            {
                id: 'existing-other-category',
                userProfileId: profile.id,
                sectionId: 'default-other',
                name: 'Groceries',
                icon: 'coins',
                systemKey: null,
                createdAt: new Date(),
                updatedAt: new Date(),
            },
            {
                id: `category-${categoryCounter++}`,
                userProfileId: profile.id,
                sectionId: created.data.id,
                name: 'Groceries',
                icon: 'shopping-cart',
                systemKey: null,
                createdAt: new Date(),
                updatedAt: new Date(),
            },
        )

        const res = await app.request(`/api/v1/sections/${created.data.id}`, {
            method: 'DELETE',
            headers: authHeader(TOKEN_USER_1),
        })

        expect(res.status).toBe(200)
        const moved = categories.find((category) => category.id !== 'existing-other-category')
        expect(sections.some((section) => section.id === created.data.id)).toBe(false)
        expect(moved).toMatchObject({
            name: 'Groceries (2)',
            sectionId: 'default-other',
        })
    })

    it('includeCategories=true includes categories', async () => {
        const createRes = await app.request('/api/v1/sections', {
            method: 'POST',
            headers: {
                ...authHeader(TOKEN_USER_1),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Food', color: '#22c55e' }),
        })
        const created = (await createRes.json()) as SuccessBody<Section>

        const profile = profilesByAuthUserId.get('auth-user-1')
        if (!profile) {
            throw new Error('Missing profile')
        }

        categories.push({
            id: `category-${categoryCounter++}`,
            userProfileId: profile.id,
            sectionId: created.data.id,
            name: 'Groceries',
            icon: 'shopping-cart',
            systemKey: null,
            createdAt: new Date(),
            updatedAt: new Date(),
        })

        const res = await app.request('/api/v1/sections?includeCategories=true', {
            headers: authHeader(TOKEN_USER_1),
        })
        const body = (await res.json()) as PaginatedBody<Section & { categories: Category[] }>

        expect(body.data[0]!.categories).toHaveLength(1)
        expect(body.data[0]!.categories[0]!.name).toBe('Groceries')
    })

    it('rejects the removed includeArchived query parameter', async () => {
        const response = await app.request('/api/v1/sections?includeArchived=true', {
            headers: authHeader(TOKEN_USER_1),
        })
        expect(response.status).toBe(422)
    })
})
