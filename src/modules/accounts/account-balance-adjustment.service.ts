import { MAX_DECIMAL_12_2 } from '../../shared/money/schema.js'
import { fromCents, serializeDecimal, toCents } from '../../shared/money/decimal.js'
import { AppError } from '../../shared/errors/AppError.js'
import type { AuthUser } from '../../types/app.js'
import { getOrCreateUserProfile } from '../auth/auth.service.js'
import { findByIdForUser } from './account.repository.js'
import {
    findAccountBalanceAdjustments,
    countAccountBalanceAdjustments,
    createAccountBalanceAdjustment,
} from './account-balance-adjustment.repository.js'
import { calculateAccountBalance } from './account-balance.service.js'
import {
    lockAccountsForBalanceMutation,
    runAccountBalanceTransaction,
} from './account-balance.repository.js'
import type {
    CreateAccountBalanceAdjustmentInput,
    GetAccountBalanceAdjustmentsQueryInput,
} from './account-balance-adjustment.schema.js'

const serializeAdjustment = (adjustment: {
    id: string
    accountId: string
    amount: unknown
    previousBalance: unknown
    resultingBalance: unknown
    note: string | null
    createdAt: Date | string
}) => ({
    id: adjustment.id,
    accountId: adjustment.accountId,
    amount: serializeDecimal(adjustment.amount),
    previousBalance: serializeDecimal(adjustment.previousBalance),
    resultingBalance: serializeDecimal(adjustment.resultingBalance),
    note: adjustment.note,
    createdAt:
        adjustment.createdAt instanceof Date
            ? adjustment.createdAt.toISOString()
            : new Date(adjustment.createdAt).toISOString(),
})

const ensureFitsDecimal12_2 = (value: bigint, label: string) => {
    if (value > toCents(MAX_DECIMAL_12_2) || value < -toCents(MAX_DECIMAL_12_2)) {
        throw new AppError('VALIDATION_ERROR', `${label} exceeds the maximum supported value`, 422)
    }
}

export const reconcileAccountBalance = async (
    authUser: AuthUser,
    accountId: string,
    input: CreateAccountBalanceAdjustmentInput,
) => {
    const profile = await getOrCreateUserProfile(authUser)

    return runAccountBalanceTransaction(async (tx) => {
        await lockAccountsForBalanceMutation(tx, profile.id, [accountId])
        const account = await tx.account.findFirst({
            where: { id: accountId, userProfileId: profile.id },
        })
        if (!account) throw new AppError('NOT_FOUND', 'Account not found', 404)
        if (account.isArchived) {
            throw new AppError('VALIDATION_ERROR', 'Archived accounts cannot be reconciled.', 422)
        }

        const previousBalance = await calculateAccountBalance(
            profile.id,
            account.id,
            Number(account.startingBalance),
            tx,
        )
        const previousCents = toCents(previousBalance)
        const actualCents = toCents(input.actualBalance)
        const amountCents = actualCents - previousCents

        ensureFitsDecimal12_2(previousCents, 'Current balance')
        ensureFitsDecimal12_2(amountCents, 'Balance correction')

        if (amountCents === 0n) {
            return {
                adjustment: null,
                currentBalance: fromCents(previousCents),
                noOp: true,
            }
        }

        const adjustment = await createAccountBalanceAdjustment(tx, {
            accountId: account.id,
            amount: fromCents(amountCents),
            previousBalance: fromCents(previousCents),
            resultingBalance: fromCents(actualCents),
            note: input.note ?? null,
        })

        return {
            adjustment: serializeAdjustment(adjustment),
            currentBalance: fromCents(actualCents),
            noOp: false,
        }
    })
}

export const getAccountBalanceAdjustmentHistory = async (
    authUser: AuthUser,
    accountId: string,
    query: GetAccountBalanceAdjustmentsQueryInput,
) => {
    const profile = await getOrCreateUserProfile(authUser)
    const account = await findByIdForUser(accountId, profile.id)
    if (!account) throw new AppError('NOT_FOUND', 'Account not found', 404)

    const skip = (query.page - 1) * query.pageSize
    const [adjustments, total] = await Promise.all([
        findAccountBalanceAdjustments(account.id, { skip, take: query.pageSize }),
        countAccountBalanceAdjustments(account.id),
    ])

    return {
        items: adjustments.map(serializeAdjustment),
        meta: {
            page: query.page,
            pageSize: query.pageSize,
            total,
            totalPages: Math.ceil(total / query.pageSize),
        },
    }
}
