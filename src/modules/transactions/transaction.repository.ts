import type { Prisma, PrismaClient, TransactionType } from '../../generated/prisma/client.js'
import { prisma } from '../../db/prisma.js'

type TransactionQueryClient = PrismaClient | Prisma.TransactionClient

type FindManyOptions = {
    type?: TransactionType
    accountId?: string
    categoryId?: string
    fromAccountId?: string
    toAccountId?: string
    startDate?: string
    endDate?: string
    search?: string
    skip?: number
    take?: number
}

type TransactionFilterOptions = Omit<FindManyOptions, 'skip' | 'take'>

export const transactionInclude = {
    account: { select: { id: true, name: true, color: true, icon: true, systemKey: true } },
    fromAccount: { select: { id: true, name: true, color: true, icon: true, systemKey: true } },
    toAccount: { select: { id: true, name: true, color: true, icon: true, systemKey: true } },
    category: { select: { id: true, name: true, icon: true, sectionId: true } },
} satisfies Prisma.TransactionInclude

export type TransactionWithRelations = Prisma.TransactionGetPayload<{
    include: typeof transactionInclude
}>

const isPrismaNotFoundError = (error: unknown): error is { code: string } => {
    if (typeof error !== 'object' || error === null) return false
    return 'code' in error && typeof (error as { code?: unknown }).code === 'string'
}

const buildWhere = (userProfileId: string, options: FindManyOptions) => {
    const where: Prisma.TransactionWhereInput = { userProfileId }
    if (options.type) where.type = options.type
    if (options.accountId) where.accountId = options.accountId
    if (options.categoryId) where.categoryId = options.categoryId
    if (options.fromAccountId) where.fromAccountId = options.fromAccountId
    if (options.toAccountId) where.toAccountId = options.toAccountId
    if (options.startDate || options.endDate) {
        const dateFilter: Prisma.DateTimeFilter = {}
        if (options.startDate) dateFilter.gte = new Date(options.startDate)
        if (options.endDate) dateFilter.lte = new Date(options.endDate)
        where.date = dateFilter
    }
    if (options.search) {
        where.OR = [
            { merchant: { contains: options.search, mode: 'insensitive' } },
            { note: { contains: options.search, mode: 'insensitive' } },
        ]
    }

    return where
}

export const findManyByUserProfileId = async (userProfileId: string, options: FindManyOptions) => {
    const items = await prisma.transaction.findMany({
        where: buildWhere(userProfileId, options),
        include: transactionInclude,
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
        ...(options.skip !== undefined ? { skip: options.skip } : {}),
        ...(options.take !== undefined ? { take: options.take } : {}),
    })

    return items
}

export const findOverviewTransactionsByUserProfileId = async (
    userProfileId: string,
    options: TransactionFilterOptions,
    db: TransactionQueryClient = prisma,
) => {
    return db.transaction.findMany({
        where: buildWhere(userProfileId, options),
        select: {
            type: true,
            amount: true,
            date: true,
            categoryId: true,
            category: {
                select: {
                    id: true,
                    name: true,
                    icon: true,
                    section: { select: { id: true, name: true, color: true } },
                },
            },
        },
    })
}

export const countManyByUserProfileId = async (userProfileId: string, options: FindManyOptions) => {
    return prisma.transaction.count({ where: buildWhere(userProfileId, options) })
}

export const findByIdForUser = async (
    id: string,
    userProfileId: string,
    db: TransactionQueryClient = prisma,
) => {
    return db.transaction.findFirst({
        where: { id, userProfileId },
        include: transactionInclude,
    })
}

export const createForUser = async (
    userProfileId: string,
    data: Prisma.TransactionUncheckedCreateInput,
    db: TransactionQueryClient = prisma,
) => {
    return db.transaction.create({
        data: { ...data, userProfileId },
        include: transactionInclude,
    })
}

export const updateForUser = async (
    id: string,
    userProfileId: string,
    data: Prisma.TransactionUpdateInput,
    db: TransactionQueryClient = prisma,
) => {
    try {
        return await db.transaction.update({
            where: { id, userProfileId },
            data,
            include: transactionInclude,
        })
    } catch (e) {
        // Prisma P2025: record not found
        // Mirror pattern used across repositories
        if (isPrismaNotFoundError(e) && e.code === 'P2025') return null
        throw e
    }
}

export const deleteForUser = async (
    id: string,
    userProfileId: string,
    db: TransactionQueryClient = prisma,
) => {
    try {
        return await db.transaction.delete({
            where: { id, userProfileId },
            include: transactionInclude,
        })
    } catch (e) {
        if (isPrismaNotFoundError(e) && e.code === 'P2025') return null
        throw e
    }
}

export const lockTransactionForUpdate = async (
    tx: Prisma.TransactionClient,
    id: string,
    userProfileId: string,
) => {
    await tx.$queryRaw`
        SELECT "id"
        FROM "Transaction"
        WHERE "id" = ${id} AND "userProfileId" = ${userProfileId}
        FOR UPDATE
    `
}
