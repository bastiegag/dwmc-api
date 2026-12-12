import type { AuthUser } from '../../types/app.js'
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js'
import { AppError } from '../../shared/errors/AppError.js'
import { getOrCreateUserProfile } from '../auth/auth.service.js'
import { serializeDecimal } from '../../shared/money/decimal.js'
import { getUtcMonthRange } from '../../shared/date/month.js'
import {
    findManyByUserProfileId,
    countManyByUserProfileId,
    findByIdForUser,
    createForUser,
    updateForUser,
    deleteForUser,
    lockTransactionForUpdate,
} from './transaction.repository.js'
import {
    findByIdForUser as findAccountByIdForUser,
    updateBalanceByCents,
} from '../accounts/account.repository.js'
import {
    lockAccountsForBalanceMutation,
    runAccountBalanceTransaction,
} from '../accounts/account-balance.repository.js'
import {
    findByIdForUser as findCategoryByIdForUser,
    findUncategorizedForUser,
} from '../categories/category.repository.js'
import { toCents } from '../../shared/money/decimal.js'
import type { TransactionWithRelations } from './transaction.repository.js'
import type {
    CreateTransactionInput,
    GetTransactionsQueryInput,
    UpdateTransactionInput,
} from './transaction.schema.js'

type TransactionKind = CreateTransactionInput['type']

type AccountReference = NonNullable<TransactionWithRelations['account']>
type SerializedAccountReference = Omit<AccountReference, 'systemKey'> & { isSystem: boolean }

type SerializedTransaction = {
    id: string
    type: TransactionWithRelations['type']
    amount: number
    date: string
    merchant: string | null
    note: string | null
    accountId: string | null
    fromAccountId: string | null
    toAccountId: string | null
    categoryId: string | null
    createdAt: string
    updatedAt: string
    account: SerializedAccountReference | null
    fromAccount: SerializedAccountReference | null
    toAccount: SerializedAccountReference | null
    category: TransactionWithRelations['category']
}

const serializeAccountReference = (
    account: AccountReference | null,
): SerializedAccountReference | null => {
    if (!account) return null
    const { systemKey, ...publicAccount } = account
    return {
        ...publicAccount,
        isSystem: systemKey !== null && systemKey !== undefined,
    }
}

const serializeTransaction = (tx: TransactionWithRelations): SerializedTransaction => {
    const toIso = (value: Date | string | number) => {
        return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
    }

    return {
        id: tx.id,
        type: tx.type,
        amount: serializeDecimal(tx.amount),
        date: toIso(tx.date),
        merchant: tx.merchant,
        note: tx.note,
        accountId: tx.accountId,
        fromAccountId: tx.fromAccountId,
        toAccountId: tx.toAccountId,
        categoryId: tx.categoryId,
        createdAt: toIso(tx.createdAt),
        updatedAt: toIso(tx.updatedAt),
        account: serializeAccountReference(tx.account),
        fromAccount: serializeAccountReference(tx.fromAccount),
        toAccount: serializeAccountReference(tx.toAccount),
        category: tx.category,
    }
}

const ensureAccountOwned = async (
    accountId: string | null | undefined,
    userProfileId: string,
    db?: PrismaClient | Prisma.TransactionClient,
) => {
    if (!accountId) return null
    const acct = await findAccountByIdForUser(accountId, userProfileId, db)
    if (!acct) throw new AppError('NOT_FOUND', 'Account not found', 404)
    return acct
}

const ensureCategoryOwned = async (
    categoryId: string | null | undefined,
    userProfileId: string,
    db?: PrismaClient | Prisma.TransactionClient,
) => {
    if (!categoryId) return null
    const cat = await findCategoryByIdForUser(categoryId, userProfileId, db)
    if (!cat) throw new AppError('NOT_FOUND', 'Category not found', 404)
    return cat
}

const ensurePositiveAmount = (amount: number) => {
    if (!Number.isFinite(amount)) {
        throw new AppError('VALIDATION_ERROR', 'Amount must be finite', 422)
    }
    if (amount <= 0) throw new AppError('VALIDATION_ERROR', 'Amount must be greater than 0', 422)
}

const applyCreateRelationFields = (
    data: Prisma.TransactionUncheckedCreateInput,
    input: CreateTransactionInput,
    categoryId: string | null,
) => {
    if (input.type === 'TRANSFER') {
        data.fromAccountId = input.fromAccountId
        data.toAccountId = input.toAccountId
        data.accountId = null
        data.categoryId = null
        return
    }

    data.accountId = input.accountId ?? null
    data.categoryId = categoryId
    data.fromAccountId = null
    data.toAccountId = null
}

const getUpdatedRelationFields = (
    input: UpdateTransactionInput,
    existing: TransactionWithRelations,
    resultingType: TransactionKind,
    categoryId: string | null,
): Pick<
    Prisma.TransactionUncheckedUpdateInput,
    'accountId' | 'fromAccountId' | 'toAccountId' | 'categoryId'
> => {
    if (resultingType === 'TRANSFER') {
        const fromId =
            input.fromAccountId !== undefined ? input.fromAccountId : existing.fromAccountId
        const toId = input.toAccountId !== undefined ? input.toAccountId : existing.toAccountId
        if (input.fromAccountId === null && existing.fromAccountId !== null) {
            throw new AppError('VALIDATION_ERROR', 'Transfer source cannot be cleared.', 422)
        }
        if (input.toAccountId === null && existing.toAccountId !== null) {
            throw new AppError('VALIDATION_ERROR', 'Transfer destination cannot be cleared.', 422)
        }
        if (fromId && toId && fromId === toId)
            throw new AppError('VALIDATION_ERROR', 'Transfer accounts must be different.', 422)
        return {
            fromAccountId: fromId,
            toAccountId: toId,
            accountId: null,
            categoryId: null,
        }
    }

    const accountId = (input.accountId !== undefined ? input.accountId : existing.accountId) ?? null
    if (input.accountId === null && existing.accountId !== null) {
        throw new AppError('VALIDATION_ERROR', 'Transaction account cannot be cleared.', 422)
    }

    if (resultingType === 'INCOME' || resultingType === 'EXPENSE') {
        return {
            accountId,
            fromAccountId: null,
            toAccountId: null,
            categoryId,
        }
    }

    return {
        accountId,
        fromAccountId: null,
        toAccountId: null,
        categoryId: null,
    }
}

type FinancialTransaction = Pick<
    TransactionWithRelations,
    'type' | 'amount' | 'accountId' | 'fromAccountId' | 'toAccountId'
>

const addFinancialEffect = (
    deltas: Map<string, bigint>,
    transaction: FinancialTransaction,
    direction: 1n | -1n,
) => {
    const amount = toCents(transaction.amount) * direction
    const add = (accountId: string | null, cents: bigint) => {
        if (accountId) deltas.set(accountId, (deltas.get(accountId) ?? 0n) + cents)
    }

    if (transaction.type === 'INCOME') add(transaction.accountId, amount)
    if (transaction.type === 'EXPENSE') add(transaction.accountId, -amount)
    if (transaction.type === 'TRANSFER') {
        add(transaction.fromAccountId, -amount)
        add(transaction.toAccountId, amount)
    }
}

const applyTransactionBalanceChange = async (
    tx: Prisma.TransactionClient,
    userProfileId: string,
    previous: FinancialTransaction | null,
    next: FinancialTransaction | null,
) => {
    const deltas = new Map<string, bigint>()
    if (previous) addFinancialEffect(deltas, previous, -1n)
    if (next) addFinancialEffect(deltas, next, 1n)

    for (const [accountId, cents] of deltas) {
        if (cents !== 0n) {
            await updateBalanceByCents(accountId, userProfileId, cents, tx)
        }
    }
}

export const listTransactions = async (authUser: AuthUser, query: GetTransactionsQueryInput) => {
    const profile = await getOrCreateUserProfile(authUser)

    // Validate ownership of filter IDs
    if (query.accountId) await ensureAccountOwned(query.accountId, profile.id)
    if (query.fromAccountId) await ensureAccountOwned(query.fromAccountId, profile.id)
    if (query.toAccountId) await ensureAccountOwned(query.toAccountId, profile.id)
    if (query.categoryId) await ensureCategoryOwned(query.categoryId, profile.id)

    // Handle month -> start/end
    let startDate: string | undefined = query.startDate
    let endDate: string | undefined = query.endDate
    if (query.month) {
        const { start, next } = getUtcMonthRange(query.month)
        startDate = start.toISOString()
        // use ISO string for endDate (exclusive upper bound handled by query)
        endDate = new Date(next.getTime() - 1).toISOString()
    }

    const skip = (query.page - 1) * query.pageSize
    const take = query.pageSize

    const items = await findManyByUserProfileId(profile.id, {
        type: query.type,
        accountId: query.accountId,
        categoryId: query.categoryId,
        fromAccountId: query.fromAccountId,
        toAccountId: query.toAccountId,
        startDate: startDate,
        endDate: endDate,
        search: query.search,
        skip,
        take,
    })

    const total = await countManyByUserProfileId(profile.id, {
        type: query.type,
        accountId: query.accountId,
        categoryId: query.categoryId,
        fromAccountId: query.fromAccountId,
        toAccountId: query.toAccountId,
        startDate: startDate,
        endDate: endDate,
        search: query.search,
    })

    const totalPages = Math.ceil(total / query.pageSize)

    return {
        items: items.map(serializeTransaction),
        meta: {
            page: query.page,
            pageSize: query.pageSize,
            total,
            totalPages,
        },
    }
}

export const createTransaction = async (authUser: AuthUser, input: CreateTransactionInput) => {
    const profile = await getOrCreateUserProfile(authUser)

    return runAccountBalanceTransaction(async (tx) => {
        const accountIds =
            input.type === 'TRANSFER' ? [input.fromAccountId, input.toAccountId] : [input.accountId]
        await lockAccountsForBalanceMutation(
            tx,
            profile.id,
            accountIds.filter((id): id is string => Boolean(id)),
        )

        let categoryId: string | null = null
        if (input.type === 'INCOME' || input.type === 'EXPENSE') {
            if (!input.accountId)
                throw new AppError(
                    'VALIDATION_ERROR',
                    'Income transactions require an account.',
                    422,
                )
            await ensureAccountOwned(input.accountId, profile.id, tx)
            const category =
                'categoryId' in input && input.categoryId !== null && input.categoryId !== undefined
                    ? await ensureCategoryOwned(input.categoryId, profile.id, tx)
                    : await findUncategorizedForUser(profile.id, tx)
            categoryId = category?.id ?? null
            ensurePositiveAmount(input.amount)
        } else if (input.type === 'TRANSFER') {
            if (!input.fromAccountId || !input.toAccountId)
                throw new AppError(
                    'VALIDATION_ERROR',
                    'Transfer transactions require both fromAccountId and toAccountId.',
                    422,
                )
            if (input.fromAccountId === input.toAccountId)
                throw new AppError('VALIDATION_ERROR', 'Transfer accounts must be different.', 422)
            await ensureAccountOwned(input.fromAccountId, profile.id, tx)
            await ensureAccountOwned(input.toAccountId, profile.id, tx)
            ensurePositiveAmount(input.amount)
        }

        const data: Prisma.TransactionUncheckedCreateInput = {
            type: input.type,
            amount: input.amount,
            date: new Date(input.date),
            merchant: 'merchant' in input ? (input.merchant ?? null) : null,
            note: input.note ?? null,
            userProfileId: profile.id,
        }

        applyCreateRelationFields(data, input, categoryId)

        const created = await createForUser(profile.id, data, tx)
        await applyTransactionBalanceChange(tx, profile.id, null, created)
        return serializeTransaction(created)
    })
}

export const getTransactionById = async (authUser: AuthUser, id: string) => {
    const profile = await getOrCreateUserProfile(authUser)
    const tx = await findByIdForUser(id, profile.id)
    if (!tx) throw new AppError('NOT_FOUND', 'Transaction not found', 404)
    return serializeTransaction(tx)
}

export const updateTransaction = async (
    authUser: AuthUser,
    id: string,
    input: UpdateTransactionInput,
) => {
    const profile = await getOrCreateUserProfile(authUser)
    return runAccountBalanceTransaction(async (tx) => {
        await lockTransactionForUpdate(tx, id, profile.id)
        const existing = await findByIdForUser(id, profile.id, tx)
        if (!existing) throw new AppError('NOT_FOUND', 'Transaction not found', 404)

        const resultingType = input.type ?? existing.type
        const data: Prisma.TransactionUncheckedUpdateInput = {
            ...(input.amount !== undefined ? { amount: input.amount } : {}),
            ...(input.date !== undefined ? { date: new Date(input.date) } : {}),
            ...(input.merchant !== undefined ? { merchant: input.merchant } : {}),
            ...(input.note !== undefined ? { note: input.note } : {}),
        }

        let categoryId: string | null = null
        if (resultingType === 'INCOME' || resultingType === 'EXPENSE') {
            if (input.categoryId === null) {
                categoryId = (await findUncategorizedForUser(profile.id, tx)).id
            } else if (typeof input.categoryId === 'string') {
                categoryId =
                    (await ensureCategoryOwned(input.categoryId, profile.id, tx))?.id ?? null
            } else if (existing.categoryId) {
                categoryId = existing.categoryId
            } else {
                categoryId = (await findUncategorizedForUser(profile.id, tx)).id
            }
        }

        const relationFields = getUpdatedRelationFields(input, existing, resultingType, categoryId)
        Object.assign(data, relationFields)

        if (existing.type !== resultingType) {
            if (
                (resultingType === 'INCOME' || resultingType === 'EXPENSE') &&
                !relationFields.accountId
            ) {
                throw new AppError(
                    'VALIDATION_ERROR',
                    `${resultingType} transactions require an account when changing type.`,
                    422,
                )
            }
            if (
                resultingType === 'TRANSFER' &&
                (!relationFields.fromAccountId || !relationFields.toAccountId)
            ) {
                throw new AppError(
                    'VALIDATION_ERROR',
                    'Transfer transactions require both accounts when changing type.',
                    422,
                )
            }
        }

        if (input.type !== undefined) data.type = input.type

        const accountIds = [
            existing.accountId,
            existing.fromAccountId,
            existing.toAccountId,
            relationFields.accountId,
            relationFields.fromAccountId,
            relationFields.toAccountId,
        ].filter((accountId): accountId is string => typeof accountId === 'string')
        await lockAccountsForBalanceMutation(tx, profile.id, accountIds)

        if (typeof input.accountId === 'string') {
            await ensureAccountOwned(input.accountId, profile.id, tx)
        }
        if (typeof input.fromAccountId === 'string') {
            await ensureAccountOwned(input.fromAccountId, profile.id, tx)
        }
        if (typeof input.toAccountId === 'string') {
            await ensureAccountOwned(input.toAccountId, profile.id, tx)
        }
        const amountToCheck = input.amount !== undefined ? input.amount : Number(existing.amount)
        ensurePositiveAmount(amountToCheck)

        const updated = await updateForUser(id, profile.id, data, tx)
        if (!updated) throw new AppError('NOT_FOUND', 'Transaction not found', 404)
        await applyTransactionBalanceChange(tx, profile.id, existing, updated)
        return serializeTransaction(updated)
    })
}

export const deleteTransaction = async (authUser: AuthUser, id: string) => {
    const profile = await getOrCreateUserProfile(authUser)

    return runAccountBalanceTransaction(async (tx) => {
        await lockTransactionForUpdate(tx, id, profile.id)
        const existing = await findByIdForUser(id, profile.id, tx)
        if (!existing) throw new AppError('NOT_FOUND', 'Transaction not found', 404)
        const accountIds = [
            existing.accountId,
            existing.fromAccountId,
            existing.toAccountId,
        ].filter((accountId): accountId is string => typeof accountId === 'string')
        await lockAccountsForBalanceMutation(tx, profile.id, accountIds)

        const deleted = await deleteForUser(id, profile.id, tx)
        if (!deleted) throw new AppError('NOT_FOUND', 'Transaction not found', 404)
        await applyTransactionBalanceChange(tx, profile.id, existing, null)
        return serializeTransaction(deleted)
    })
}
