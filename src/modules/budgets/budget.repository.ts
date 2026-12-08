import { Prisma } from '@prisma/client'
import { prisma } from '../../db/prisma.js'

const budgetInclude = {
    category: {
        select: {
            id: true,
            name: true,
            icon: true,
            sectionId: true,
            section: { select: { id: true, name: true, color: true } },
        },
    },
    budgetSection: {
        select: { id: true, name: true, month: true },
    },
} satisfies Prisma.BudgetInclude

export const findManyByUserProfileId = async (
    userProfileId: string,
    options: { month: string; categoryId?: string; includeArchived?: boolean },
) => {
    const items = await prisma.budget.findMany({
        where: {
            userProfileId,
            month: options.month,
            ...(options.includeArchived ? {} : { isArchived: false }),
            ...(options.categoryId ? { categoryId: options.categoryId } : {}),
        },
        include: budgetInclude,
        orderBy: [{ budgetSection: { name: 'asc' } }, { category: { name: 'asc' } }],
    })

    return items
}

export const findByIdForUser = async (id: string, userProfileId: string) => {
    return prisma.budget.findFirst({
        where: { id, userProfileId },
        include: budgetInclude,
    })
}

export const createForUser = async (
    userProfileId: string,
    data: Prisma.BudgetUncheckedCreateInput,
) => {
    return prisma.budget.create({
        data: { ...data, userProfileId },
        include: budgetInclude,
    })
}

export const updateForUser = async (
    id: string,
    userProfileId: string,
    data: Prisma.BudgetUpdateInput,
) => {
    try {
        return await prisma.budget.update({
            where: { id, userProfileId },
            data,
            include: budgetInclude,
        })
    } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2025') {
            return null
        }
        throw e
    }
}

export const archiveForUser = async (id: string, userProfileId: string) => {
    try {
        return await prisma.budget.update({
            where: { id, userProfileId },
            data: { isArchived: true },
            include: budgetInclude,
        })
    } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2025') {
            return null
        }
        throw e
    }
}

export const findDuplicateByCategoryAndMonth = async (
    userProfileId: string,
    categoryId: string,
    month: string,
    excludeId?: string,
) => {
    // Some Prisma clients / test mocks may not support passing complex `id` filters
    // (e.g. `{ id: { not: excludeId } }`). To keep behavior deterministic and
    // test-friendly, query by the unique keys then exclude the id in JS if needed.
    const where: Prisma.BudgetWhereInput = { userProfileId, categoryId, month }
    const found = await prisma.budget.findFirst({ where })
    if (!found) return null
    if (excludeId && found.id === excludeId) return null
    return found
}

export const findBudgetSectionByIdForUser = async (id: string, userProfileId: string) => {
    return prisma.budgetSection.findFirst({
        where: { id, userProfileId },
    })
}

export const findExpenseTotalsByCategoryForMonth = async (
    userProfileId: string,
    startIso: string,
    nextMonthStartIso: string,
) => {
    // groupBy by categoryId to get sum and count of expense transactions
    const result = await prisma.transaction.groupBy({
        by: ['categoryId'],
        where: {
            userProfileId,
            isArchived: false,
            type: 'EXPENSE',
            date: { gte: new Date(startIso), lt: new Date(nextMonthStartIso) },
            categoryId: { not: null },
        },
        _sum: { amount: true },
        _count: { id: true },
    })

    return result
}

export default {}
