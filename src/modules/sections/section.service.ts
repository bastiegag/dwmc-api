import type { Category, Section } from '@prisma/client'
import type { AuthUser } from '../../types/app.js'
import { AppError } from '../../shared/errors/AppError.js'
import { getOrCreateUserProfile } from '../auth/auth.service.js'
import {
    createForUser,
    deleteAndMoveCategoriesForUser,
    findByIdForUser,
    findDuplicateByName,
    findManyByUserProfileId,
    updateForUser,
} from './section.repository.js'
import type {
    CreateSectionInput,
    GetSectionsQueryInput,
    UpdateSectionInput,
} from './section.schema.js'

const serializeCategory = ({ systemKey, ...category }: Category) => ({
    ...category,
    isSystem: systemKey !== null,
})

const serializeSection = (section: Section & { categories?: Category[] }) => {
    const { systemKey, categories, ...fields } = section
    return {
        ...fields,
        isSystem: systemKey !== null,
        ...(categories !== undefined ? { categories: categories.map(serializeCategory) } : {}),
    }
}

export const listSections = async (authUser: AuthUser, query: GetSectionsQueryInput) => {
    const profile = await getOrCreateUserProfile(authUser)
    const result = await findManyByUserProfileId(profile.id, {
        includeCategories: query.includeCategories,
        cursor: query.cursor,
        limit: query.limit,
    })

    return { ...result, items: result.items.map(serializeSection) }
}

export const createSection = async (authUser: AuthUser, input: CreateSectionInput) => {
    const profile = await getOrCreateUserProfile(authUser)

    const duplicate = await findDuplicateByName(profile.id, input.name)
    if (duplicate) {
        throw new AppError('CONFLICT', 'Section name already exists', 409)
    }

    return serializeSection(await createForUser(profile.id, input))
}

export const getSectionById = async (
    authUser: AuthUser,
    id: string,
    includeCategories: boolean,
) => {
    const profile = await getOrCreateUserProfile(authUser)

    const section = await findByIdForUser(id, profile.id, { includeCategories })
    if (!section) {
        throw new AppError('NOT_FOUND', 'Section not found', 404)
    }

    return serializeSection(section)
}

export const updateSection = async (authUser: AuthUser, id: string, input: UpdateSectionInput) => {
    const profile = await getOrCreateUserProfile(authUser)

    const existing = await findByIdForUser(id, profile.id)
    if (!existing) {
        throw new AppError('NOT_FOUND', 'Section not found', 404)
    }
    if (existing.systemKey !== null) {
        throw new AppError('CONFLICT', 'The default section cannot be modified', 409)
    }

    if (input.name) {
        const duplicate = await findDuplicateByName(profile.id, input.name, id)
        if (duplicate) {
            throw new AppError('CONFLICT', 'Section name already exists', 409)
        }
    }

    const updated = await updateForUser(id, profile.id, input)
    if (!updated) {
        throw new AppError('NOT_FOUND', 'Section not found', 404)
    }

    return serializeSection(updated)
}

export const deleteSection = async (authUser: AuthUser, id: string) => {
    const profile = await getOrCreateUserProfile(authUser)
    const existing = await findByIdForUser(id, profile.id)
    if (!existing) {
        throw new AppError('NOT_FOUND', 'Section not found', 404)
    }
    if (existing.systemKey !== null) {
        throw new AppError('CONFLICT', 'The default section cannot be deleted', 409)
    }

    const deleted = await deleteAndMoveCategoriesForUser(id, profile.id)
    if (!deleted) {
        throw new AppError('NOT_FOUND', 'Section not found', 404)
    }

    return serializeSection(deleted)
}
