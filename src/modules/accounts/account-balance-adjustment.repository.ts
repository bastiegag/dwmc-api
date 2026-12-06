import type { Prisma } from '@prisma/client'
import { prisma } from '../../db/prisma.js'

export const createAccountBalanceAdjustment = (
    tx: Prisma.TransactionClient,
    data: {
        accountId: string
        amount: number
        previousBalance: number
        resultingBalance: number
        note: string | null
    },
) => tx.accountBalanceAdjustment.create({ data })

export const findAccountBalanceAdjustments = (
    accountId: string,
    options: { skip: number; take: number },
) =>
    prisma.accountBalanceAdjustment.findMany({
        where: { accountId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: options.skip,
        take: options.take,
    })

export const countAccountBalanceAdjustments = (accountId: string) =>
    prisma.accountBalanceAdjustment.count({ where: { accountId } })
