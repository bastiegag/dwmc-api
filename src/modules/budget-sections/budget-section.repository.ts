import { Prisma } from '../../generated/prisma/client.js'
import { prisma } from '../../db/prisma.js'

export const findManyByUserProfileId = async (
    userProfileId: string,
    options: { month: string; cursor?: string; limit: number },
) => {
    const items = await prisma.budgetSection.findMany({
        where: { userProfileId, month: options.month },
        orderBy: { name: 'asc' },
        take: options.limit + 1,
        ...(options.cursor ? { cursor: { id: options.cursor }, skip: 1 } : {}),
    })

    const hasNextPage = items.length > options.limit
    const data = hasNextPage ? items.slice(0, options.limit) : items
    const lastId = data.at(-1)?.id ?? null
    return { items: data, nextCursor: hasNextPage ? lastId : null }
}

export const findByIdForUser = async (id: string, userProfileId: string) => {
    return prisma.budgetSection.findFirst({
        where: { id, userProfileId },
    })
}

export const findDuplicateByName = async (
    userProfileId: string,
    month: string,
    name: string,
    excludeId?: string,
) => {
    return prisma.budgetSection.findFirst({
        where: {
            userProfileId,
            month,
            name,
            ...(excludeId ? { id: { not: excludeId } } : {}),
        },
    })
}

export const createForUser = async (
    userProfileId: string,
    data: { name: string; month: string },
) => {
    return prisma.budgetSection.create({
        data: { ...data, userProfileId },
    })
}

export const updateForUser = async (
    id: string,
    userProfileId: string,
    data: Prisma.BudgetSectionUpdateInput,
) => {
    try {
        return await prisma.budgetSection.update({
            where: { id, userProfileId },
            data,
        })
    } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
            return null
        }
        throw error
    }
}

export const deleteIfEmptyForUser = async (id: string, userProfileId: string) => {
    return prisma.budgetSection.deleteMany({
        where: {
            id,
            userProfileId,
            budgets: { none: {} },
        },
    })
}
