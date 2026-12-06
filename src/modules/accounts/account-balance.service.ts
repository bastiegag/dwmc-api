import { fromCents, toCents } from '../../shared/money/decimal.js'
import type { Prisma, PrismaClient } from '@prisma/client'
import {
    findBalanceAdjustmentTotalsByAccountIds,
    findBalanceTotalsByAccountIds,
} from './account-balance.repository.js'

type BalanceQueryClient = PrismaClient | Prisma.TransactionClient

/**
 * Calculate current account balances from grouped transaction and adjustment queries.
 */
export const calculateAccountBalances = async (
    userProfileId: string,
    accounts: Array<{ id: string; startingBalance: number }>,
    db?: BalanceQueryClient,
) => {
    const accountIds = accounts.map((account) => account.id)
    const [totals, adjustmentTotals] = await Promise.all([
        findBalanceTotalsByAccountIds(userProfileId, accountIds, db),
        findBalanceAdjustmentTotalsByAccountIds(userProfileId, accountIds, db),
    ])
    const balances = new Map<string, bigint>()

    const add = (accountId: string, amount: bigint) => {
        balances.set(accountId, (balances.get(accountId) ?? 0n) + amount)
    }

    for (const total of totals) {
        const amount = toCents(total._sum.amount ?? 0)
        if (total.type === 'INCOME' && total.accountId) add(total.accountId, amount)
        if (total.type === 'EXPENSE' && total.accountId) add(total.accountId, -amount)
        if (total.type === 'TRANSFER' && total.toAccountId) add(total.toAccountId, amount)
        if (total.type === 'TRANSFER' && total.fromAccountId) add(total.fromAccountId, -amount)
    }

    for (const total of adjustmentTotals) {
        add(total.accountId, toCents(total._sum.amount ?? 0))
    }

    return new Map(
        accounts.map((account) => [
            account.id,
            fromCents(toCents(account.startingBalance) + (balances.get(account.id) ?? 0n)),
        ]),
    )
}

export const calculateAccountBalance = async (
    userProfileId: string,
    accountId: string,
    startingBalance: number,
    db?: BalanceQueryClient,
) => {
    const balances = await calculateAccountBalances(
        userProfileId,
        [{ id: accountId, startingBalance }],
        db,
    )
    return balances.get(accountId) ?? startingBalance
}

export default { calculateAccountBalance, calculateAccountBalances }
