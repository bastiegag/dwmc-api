import { Prisma } from '../../generated/prisma/client.js'
import { prisma } from '../../db/prisma.js'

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

export const lockTransactionsReferencingAccount = async (
    tx: Prisma.TransactionClient,
    userProfileId: string,
    accountId: string,
) => {
    await tx.$queryRaw`
        SELECT "id"
        FROM "Transaction"
        WHERE "userProfileId" = ${userProfileId}
          AND (
            "accountId" = ${accountId}
            OR "fromAccountId" = ${accountId}
            OR "toAccountId" = ${accountId}
          )
        ORDER BY "id"
        FOR UPDATE
    `
}
