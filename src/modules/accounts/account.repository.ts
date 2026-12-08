import { Prisma, type PrismaClient } from '@prisma/client'
import { prisma } from '../../db/prisma.js'

type AccountQueryClient = PrismaClient | Prisma.TransactionClient

export const findManyByUserProfileId = async (
    userProfileId: string,
    options: { includeArchived: boolean },
) => {
    return prisma.account.findMany({
        where: {
            userProfileId,
            ...(options.includeArchived ? {} : { isArchived: false }),
        },
        orderBy: { name: 'asc' },
    })
}

export const findByIdForUser = async (
    id: string,
    userProfileId: string,
    db: AccountQueryClient = prisma,
) => {
    return db.account.findFirst({
        where: { id, userProfileId },
    })
}

export const createForUser = async (
    userProfileId: string,
    data: {
        name: string
        currentBalance: number
        goal: number | null
        color: string
        icon: string
    },
) => {
    return prisma.account.create({
        data: {
            userProfileId,
            name: data.name,
            currentBalance: data.currentBalance,
            goal: data.goal,
            color: data.color,
            icon: data.icon,
        },
    })
}

export const updateBalanceByCents = async (
    id: string,
    userProfileId: string,
    cents: bigint,
    db: AccountQueryClient = prisma,
) => {
    const amount = new Prisma.Decimal((cents < 0n ? -cents : cents).toString()).div(100)
    return db.account.update({
        where: { id, userProfileId },
        data: {
            currentBalance: cents < 0n ? { decrement: amount } : { increment: amount },
        },
    })
}

export const updateForUser = async (
    id: string,
    userProfileId: string,
    data: Prisma.AccountUpdateInput,
) => {
    try {
        return await prisma.account.update({
            where: { id, userProfileId },
            data,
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
        return await prisma.account.update({
            where: { id, userProfileId },
            data: { isArchived: true },
        })
    } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2025') {
            return null
        }
        throw e
    }
}

export const findDuplicateByName = async (
    userProfileId: string,
    name: string,
    excludeId?: string,
) => {
    return prisma.account.findFirst({
        where: {
            userProfileId,
            name,
            ...(excludeId ? { id: { not: excludeId } } : {}),
        },
    })
}
