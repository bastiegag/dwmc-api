import type { AuthUser } from '../../types/app.js'
import { Prisma, type PrismaClient } from '../../generated/prisma/client.js'
import { prisma } from '../../db/prisma.js'
import { AppError } from '../../shared/errors/AppError.js'
import { getOrCreateUserProfile } from '../auth/auth.service.js'
import { fromCents, serializeDecimal, toCents } from '../../shared/money/decimal.js'
import { getUtcMonthRange } from '../../shared/date/month.js'
import {
    findManyByUserProfileId,
    countManyByUserProfileId,
    findByIdForUser,
    createForUser,
    findOverviewTransactionsByUserProfileId,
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
import type { TransactionWithRelations } from './transaction.repository.js'
import type {
    CreateTransactionInput,
    GetTransactionsQueryInput,
    GetTransactionOverviewQueryInput,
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

type TransactionFilterInput = Pick<
    GetTransactionsQueryInput,
    | 'type'
    | 'accountId'
    | 'categoryId'
    | 'fromAccountId'
    | 'toAccountId'
    | 'month'
    | 'startDate'
    | 'endDate'
    | 'search'
>

const validateTransactionFilterOwnership = async (
    userProfileId: string,
    query: TransactionFilterInput,
    db?: PrismaClient | Prisma.TransactionClient,
) => {
    if (query.accountId) await ensureAccountOwned(query.accountId, userProfileId, db)
    if (query.fromAccountId) await ensureAccountOwned(query.fromAccountId, userProfileId, db)
    if (query.toAccountId) await ensureAccountOwned(query.toAccountId, userProfileId, db)
    if (query.categoryId) await ensureCategoryOwned(query.categoryId, userProfileId, db)
}

const buildTransactionFilterOptions = (query: TransactionFilterInput) => {
    let startDate = query.startDate
    let endDate = query.endDate
    if (query.month) {
        const { start, next } = getUtcMonthRange(query.month)
        startDate = start.toISOString()
        endDate = new Date(next.getTime() - 1).toISOString()
    }

    return {
        type: query.type,
        accountId: query.accountId,
        categoryId: query.categoryId,
        fromAccountId: query.fromAccountId,
        toAccountId: query.toAccountId,
        startDate,
        endDate,
        search: query.search,
    }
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

    await validateTransactionFilterOwnership(profile.id, query)
    const filterOptions = buildTransactionFilterOptions(query)

    const skip = (query.page - 1) * query.pageSize
    const take = query.pageSize

    const items = await findManyByUserProfileId(profile.id, {
        ...filterOptions,
        skip,
        take,
    })

    const total = await countManyByUserProfileId(profile.id, filterOptions)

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

type OverviewTransaction = Awaited<
    ReturnType<typeof findOverviewTransactionsByUserProfileId>
>[number]

type OverviewDailyTotals = {
    date: string
    incomeCents: bigint
    expenseCents: bigint
    transferCents: bigint
}

type ExpenseCategoryTotals = {
    categoryId: string | null
    name: string | null
    icon: string | null
    section: { id: string; name: string; color: string } | null
    totalCents: bigint
    transactionCount: number
}

const aggregateTransactionOverview = (
    month: string,
    start: Date,
    next: Date,
    transactions: OverviewTransaction[],
) => {
    const millisecondsPerDay = 24 * 60 * 60 * 1000
    const daysInMonth = Math.round((next.getTime() - start.getTime()) / millisecondsPerDay)
    const dailyTotals = new Map<string, OverviewDailyTotals>()

    for (let day = 0; day < daysInMonth; day += 1) {
        const date = new Date(start.getTime() + day * millisecondsPerDay).toISOString().slice(0, 10)
        dailyTotals.set(date, {
            date,
            incomeCents: 0n,
            expenseCents: 0n,
            transferCents: 0n,
        })
    }

    let incomeTotalCents = 0n
    let expenseTotalCents = 0n
    let transferTotalCents = 0n
    const counts = { income: 0, expense: 0, transfer: 0 }
    const expenseCategories = new Map<string | null, ExpenseCategoryTotals>()

    for (const transaction of transactions) {
        const amountCents = toCents(transaction.amount)
        const date = transaction.date.toISOString().slice(0, 10)
        const daily = dailyTotals.get(date)
        if (!daily) throw new Error('Filtered transaction date is outside the requested month')

        if (transaction.type === 'INCOME') {
            incomeTotalCents += amountCents
            counts.income += 1
            daily.incomeCents += amountCents
        } else if (transaction.type === 'EXPENSE') {
            expenseTotalCents += amountCents
            counts.expense += 1
            daily.expenseCents += amountCents

            const categoryId = transaction.categoryId
            const category =
                categoryId !== null && transaction.category?.id === categoryId
                    ? transaction.category
                    : null
            const existing = expenseCategories.get(categoryId)
            const entry: ExpenseCategoryTotals = existing ?? {
                categoryId,
                name: category?.name ?? null,
                icon: category?.icon ?? null,
                section: category?.section ?? null,
                totalCents: 0n,
                transactionCount: 0,
            }
            entry.totalCents += amountCents
            entry.transactionCount += 1
            expenseCategories.set(categoryId, entry)
        } else {
            transferTotalCents += amountCents
            counts.transfer += 1
            daily.transferCents += amountCents
        }
    }

    const expenseBreakdown = [...expenseCategories.values()]
        .sort((left, right) => {
            if (left.totalCents > right.totalCents) return -1
            if (left.totalCents < right.totalCents) return 1
            if (left.categoryId === null) return right.categoryId === null ? 0 : 1
            if (right.categoryId === null) return -1
            return left.categoryId < right.categoryId
                ? -1
                : left.categoryId > right.categoryId
                  ? 1
                  : 0
        })
        .map((category) => ({
            categoryId: category.categoryId,
            name: category.name,
            icon: category.icon,
            section: category.section,
            total: fromCents(category.totalCents),
            transactionCount: category.transactionCount,
            percentage:
                expenseTotalCents === 0n
                    ? 0
                    : (Number(category.totalCents) / Number(expenseTotalCents)) * 100,
        }))

    return {
        month,
        totals: {
            incomeTotal: fromCents(incomeTotalCents),
            expenseTotal: fromCents(expenseTotalCents),
            transferTotal: fromCents(transferTotalCents),
            netTotal: fromCents(incomeTotalCents - expenseTotalCents),
            transactionCount: transactions.length,
        },
        counts,
        dailyCashFlow: [...dailyTotals.values()].map((day) => ({
            date: day.date,
            incomeTotal: fromCents(day.incomeCents),
            expenseTotal: fromCents(day.expenseCents),
            transferTotal: fromCents(day.transferCents),
            netTotal: fromCents(day.incomeCents - day.expenseCents),
        })),
        expenseBreakdown,
    }
}

export const getTransactionOverview = async (
    authUser: AuthUser,
    query: GetTransactionOverviewQueryInput,
) => {
    const profile = await getOrCreateUserProfile(authUser)
    const { start, next } = getUtcMonthRange(query.month)
    const filterOptions = buildTransactionFilterOptions(query)

    const transactions = await prisma.$transaction(
        async (tx) => {
            await validateTransactionFilterOwnership(profile.id, query, tx)
            return findOverviewTransactionsByUserProfileId(profile.id, filterOptions, tx)
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    )

    return aggregateTransactionOverview(query.month, start, next, transactions)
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
