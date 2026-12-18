import { Prisma } from '../../generated/prisma/client.js'
import type { AuthUser } from '../../types/app.js'
import { AppError } from '../../shared/errors/AppError.js'
import { getOrCreateUserProfile } from '../auth/auth.service.js'
import {
    createForUser,
    deleteIfEmptyForUser,
    findByIdForUser,
    findDuplicateByName,
    findManyByUserProfileId,
    updateForUser,
} from './budget-section.repository.js'
import type {
    CreateBudgetSectionInput,
    GetBudgetSectionsQueryInput,
    UpdateBudgetSectionInput,
} from './budget-section.schema.js'

const isUniqueConstraintError = (error: unknown) =>
    error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'

const isForeignKeyConstraintError = (error: unknown) =>
    (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') ||
    (error instanceof Prisma.PrismaClientUnknownRequestError &&
        error.message.includes('Budget_budgetSectionId_userProfileId_month_fkey'))

export const listBudgetSections = async (
    authUser: AuthUser,
    query: GetBudgetSectionsQueryInput,
) => {
    const profile = await getOrCreateUserProfile(authUser)
    return findManyByUserProfileId(profile.id, {
        month: query.month,
        cursor: query.cursor,
        limit: query.limit,
    })
}

export const createBudgetSection = async (authUser: AuthUser, input: CreateBudgetSectionInput) => {
    const profile = await getOrCreateUserProfile(authUser)
    const duplicate = await findDuplicateByName(profile.id, input.month, input.name)
    if (duplicate) {
        throw new AppError('CONFLICT', 'Budget section name already exists for this month', 409)
    }

    try {
        return await createForUser(profile.id, input)
    } catch (error) {
        if (isUniqueConstraintError(error)) {
            throw new AppError('CONFLICT', 'Budget section name already exists for this month', 409)
        }
        throw error
    }
}

export const updateBudgetSection = async (
    authUser: AuthUser,
    id: string,
    input: UpdateBudgetSectionInput,
) => {
    const profile = await getOrCreateUserProfile(authUser)
    const existing = await findByIdForUser(id, profile.id)
    if (!existing) {
        throw new AppError('NOT_FOUND', 'Budget section not found', 404)
    }

    if (input.name && input.name !== existing.name) {
        const duplicate = await findDuplicateByName(profile.id, existing.month, input.name, id)
        if (duplicate) {
            throw new AppError('CONFLICT', 'Budget section name already exists for this month', 409)
        }
    }

    try {
        const updated = await updateForUser(id, profile.id, input)
        if (!updated) {
            throw new AppError('NOT_FOUND', 'Budget section not found', 404)
        }
        return updated
    } catch (error) {
        if (isUniqueConstraintError(error)) {
            throw new AppError('CONFLICT', 'Budget section name already exists for this month', 409)
        }
        throw error
    }
}

export const deleteBudgetSection = async (authUser: AuthUser, id: string) => {
    const profile = await getOrCreateUserProfile(authUser)
    const existing = await findByIdForUser(id, profile.id)
    if (!existing) {
        throw new AppError('NOT_FOUND', 'Budget section not found', 404)
    }

    try {
        const result = await deleteIfEmptyForUser(id, profile.id)
        if (result.count > 0) {
            return existing
        }
    } catch (error) {
        if (isForeignKeyConstraintError(error)) {
            throw new AppError(
                'CONFLICT',
                'Budget section contains budgets and cannot be deleted',
                409,
            )
        }
        throw error
    }

    if (!(await findByIdForUser(id, profile.id))) {
        throw new AppError('NOT_FOUND', 'Budget section not found', 404)
    }
    throw new AppError('CONFLICT', 'Budget section contains budgets and cannot be deleted', 409)
}
