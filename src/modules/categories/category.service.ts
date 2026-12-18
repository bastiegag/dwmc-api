import type { AuthUser } from '../../types/app.js'
import type { Category } from '../../generated/prisma/client.js'
import { AppError } from '../../shared/errors/AppError.js'
import { getOrCreateUserProfile } from '../auth/auth.service.js'
import { findByIdForUser as findSectionByIdForUser } from '../sections/section.repository.js'
import {
    createForUser,
    deleteForUser,
    findByIdForUser,
    findDuplicateByNameInSection,
    findManyByUserProfileId,
    updateForUser,
} from './category.repository.js'
import type {
    CreateCategoryInput,
    GetCategoriesQueryInput,
    UpdateCategoryInput,
} from './category.schema.js'

const serializeCategory = ({ systemKey, ...category }: Category) => ({
    ...category,
    isSystem: systemKey !== null,
})

export const listCategories = async (authUser: AuthUser, query: GetCategoriesQueryInput) => {
    const profile = await getOrCreateUserProfile(authUser)

    if (query.sectionId) {
        const section = await findSectionByIdForUser(query.sectionId, profile.id)
        if (!section) {
            throw new AppError('VALIDATION_ERROR', 'Invalid sectionId', 400)
        }
    }

    const result = await findManyByUserProfileId(profile.id, {
        sectionId: query.sectionId,
        cursor: query.cursor,
        limit: query.limit,
    })
    return { ...result, items: result.items.map(serializeCategory) }
}

export const createCategory = async (authUser: AuthUser, input: CreateCategoryInput) => {
    const profile = await getOrCreateUserProfile(authUser)

    const section = await findSectionByIdForUser(input.sectionId, profile.id)
    if (!section) {
        throw new AppError('VALIDATION_ERROR', 'Invalid sectionId', 400)
    }

    const duplicate = await findDuplicateByNameInSection(profile.id, input.sectionId, input.name)
    if (duplicate) {
        throw new AppError('CONFLICT', 'Category name already exists in section', 409)
    }

    return serializeCategory(await createForUser(profile.id, input))
}

export const getCategoryById = async (authUser: AuthUser, id: string) => {
    const profile = await getOrCreateUserProfile(authUser)

    const category = await findByIdForUser(id, profile.id)
    if (!category) {
        throw new AppError('NOT_FOUND', 'Category not found', 404)
    }

    return serializeCategory(category)
}

export const updateCategory = async (
    authUser: AuthUser,
    id: string,
    input: UpdateCategoryInput,
) => {
    const profile = await getOrCreateUserProfile(authUser)

    const existing = await findByIdForUser(id, profile.id)
    if (!existing) {
        throw new AppError('NOT_FOUND', 'Category not found', 404)
    }

    const targetSectionId = input.sectionId ?? existing.sectionId
    if (input.sectionId) {
        const section = await findSectionByIdForUser(input.sectionId, profile.id)
        if (!section) {
            throw new AppError('VALIDATION_ERROR', 'Invalid sectionId', 400)
        }
        if (existing.systemKey !== null && input.sectionId !== existing.sectionId) {
            throw new AppError(
                'CONFLICT',
                'The default category must remain in the default section',
                409,
            )
        }
    }

    if (input.name || input.sectionId) {
        const duplicate = await findDuplicateByNameInSection(
            profile.id,
            targetSectionId,
            input.name ?? existing.name,
            id,
        )

        if (duplicate) {
            throw new AppError('CONFLICT', 'Category name already exists in section', 409)
        }
    }

    const updated = await updateForUser(id, profile.id, input)
    if (!updated) {
        throw new AppError('NOT_FOUND', 'Category not found', 404)
    }

    return serializeCategory(updated)
}

export const deleteCategory = async (authUser: AuthUser, id: string) => {
    const profile = await getOrCreateUserProfile(authUser)

    const existing = await findByIdForUser(id, profile.id)
    if (!existing) {
        throw new AppError('NOT_FOUND', 'Category not found', 404)
    }
    if (existing.systemKey !== null) {
        throw new AppError('CONFLICT', 'The default category cannot be deleted', 409)
    }

    const deleted = await deleteForUser(id, profile.id)
    if (!deleted) {
        throw new AppError('NOT_FOUND', 'Category not found', 404)
    }

    return serializeCategory(deleted)
}
