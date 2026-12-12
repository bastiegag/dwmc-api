import { Prisma, type PrismaClient } from '../../generated/prisma/client.js'
import { prisma } from '../../db/prisma.js'

type AccountQueryClient = PrismaClient | Prisma.TransactionClient

export const findManyByUserProfileId = async (userProfileId: string) => {
    return prisma.account.findMany({
        where: { userProfileId },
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
    db: AccountQueryClient = prisma,
) => {
    try {
        return await db.account.update({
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

export const deleteForUser = async (
    id: string,
    userProfileId: string,
    db: AccountQueryClient = prisma,
) => {
    try {
        return await db.account.delete({
            where: { id, userProfileId },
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
    db: AccountQueryClient = prisma,
) => {
    return db.account.findFirst({
        where: {
            userProfileId,
            name,
            ...(excludeId ? { id: { not: excludeId } } : {}),
        },
    })
}
