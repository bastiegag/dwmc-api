import { Prisma, type PrismaClient } from '@prisma/client'
import { prisma } from '../../db/prisma.js'

type BalanceQueryClient = PrismaClient | Prisma.TransactionClient

export const findBalanceTotalsByAccountIds = async (
    userProfileId: string,
    accountIds: string[],
    db: BalanceQueryClient = prisma,
) => {
    if (accountIds.length === 0) return []

    return db.transaction.groupBy({
        by: ['type', 'accountId', 'fromAccountId', 'toAccountId'],
        where: {
            userProfileId,
            isArchived: false,
            OR: [
                { accountId: { in: accountIds } },
                { fromAccountId: { in: accountIds } },
                { toAccountId: { in: accountIds } },
            ],
        },
        _sum: { amount: true },
    })
}

export const findBalanceAdjustmentTotalsByAccountIds = async (
    userProfileId: string,
    accountIds: string[],
    db: BalanceQueryClient = prisma,
) => {
    if (accountIds.length === 0) return []

    return db.accountBalanceAdjustment.groupBy({
        by: ['accountId'],
        where: {
            accountId: { in: accountIds },
            account: { userProfileId },
        },
        _sum: { amount: true },
    })
}

export const runAccountBalanceTransaction = <T>(
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
) => prisma.$transaction(operation)

export const lockAccountsForBalanceMutation = async (
    tx: Prisma.TransactionClient,
    userProfileId: string,
    accountIds: string[],
) => {
    const uniqueIds = [...new Set(accountIds)].sort()
    if (uniqueIds.length === 0) return

    await tx.$queryRaw`
        SELECT "id"
        FROM "Account"
        WHERE "userProfileId" = ${userProfileId}
          AND "id" IN (${Prisma.join(uniqueIds)})
        ORDER BY "id"
        FOR UPDATE
    `
}

export type AccountBalanceTotal = Awaited<ReturnType<typeof findBalanceTotalsByAccountIds>>[number]
