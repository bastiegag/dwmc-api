import type { Account } from '../../generated/prisma/client.js'
import type { AuthUser } from '../../types/app.js'
import { AppError } from '../../shared/errors/AppError.js'
import { toCents } from '../../shared/money/decimal.js'
import { getOrCreateUserProfile } from '../auth/auth.service.js'
import {
    createForUser,
    deleteForUser,
    findByIdForUser,
    findDuplicateByName,
    findManyByUserProfileId,
    updateForUser,
} from './account.repository.js'
import {
    lockAccountsForBalanceMutation,
    lockTransactionsReferencingAccount,
    runAccountBalanceTransaction,
} from './account-balance.repository.js'
import type { CreateAccountInput, UpdateAccountInput } from './account.schema.js'

const serializeAccount = (account: Account) => {
    const { systemKey, ...publicAccount } = account
    return {
        ...publicAccount,
        currentBalance: Number(account.currentBalance),
        goal: account.goal !== null ? Number(account.goal) : null,
        isSystem: systemKey !== null,
    }
}

export const listAccounts = async (authUser: AuthUser) => {
    const profile = await getOrCreateUserProfile(authUser)
    const accounts = await findManyByUserProfileId(profile.id)

    return accounts.map(serializeAccount)
}

export const createAccount = async (authUser: AuthUser, input: CreateAccountInput) => {
    const profile = await getOrCreateUserProfile(authUser)

    const duplicate = await findDuplicateByName(profile.id, input.name)
    if (duplicate) {
        throw new AppError('CONFLICT', 'Account name already exists', 409)
    }

    const account = await createForUser(profile.id, {
        name: input.name,
        currentBalance: input.currentBalance ?? 0,
        goal: input.goal ?? null,
        color: input.color,
        icon: input.icon,
    })

    return serializeAccount(account)
}

export const getAccountById = async (authUser: AuthUser, id: string) => {
    const profile = await getOrCreateUserProfile(authUser)

    const account = await findByIdForUser(id, profile.id)
    if (!account) {
        throw new AppError('NOT_FOUND', 'Account not found', 404)
    }

    return serializeAccount(account)
}

export const updateAccount = async (authUser: AuthUser, id: string, input: UpdateAccountInput) => {
    const profile = await getOrCreateUserProfile(authUser)

    return runAccountBalanceTransaction(async (tx) => {
        await lockAccountsForBalanceMutation(tx, profile.id, [id])
        const existing = await findByIdForUser(id, profile.id, tx)
        if (!existing) {
            throw new AppError('NOT_FOUND', 'Account not found', 404)
        }

        if (input.name) {
            const duplicate = await findDuplicateByName(profile.id, input.name, id, tx)
            if (duplicate) {
                throw new AppError('CONFLICT', 'Account name already exists', 409)
            }
        }

        const updated = await updateForUser(
            id,
            profile.id,
            {
                ...(input.name !== undefined ? { name: input.name } : {}),
                ...(input.currentBalance !== undefined
                    ? { currentBalance: input.currentBalance }
                    : {}),
                ...(input.goal !== undefined ? { goal: input.goal } : {}),
                ...(input.color !== undefined ? { color: input.color } : {}),
                ...(input.icon !== undefined ? { icon: input.icon } : {}),
            },
            tx,
        )

        if (!updated) {
            throw new AppError('NOT_FOUND', 'Account not found', 404)
        }

        return serializeAccount(updated)
    })
}

export const deleteAccount = async (authUser: AuthUser, id: string) => {
    const profile = await getOrCreateUserProfile(authUser)

    return runAccountBalanceTransaction(async (tx) => {
        const initial = await findByIdForUser(id, profile.id, tx)
        if (!initial) {
            throw new AppError('NOT_FOUND', 'Account not found', 404)
        }

        await lockTransactionsReferencingAccount(tx, profile.id, id)
        await lockAccountsForBalanceMutation(tx, profile.id, [id])

        const existing = await findByIdForUser(id, profile.id, tx)
        if (!existing) {
            throw new AppError('NOT_FOUND', 'Account not found', 404)
        }
        if (existing.systemKey === 'DEFAULT') {
            throw new AppError('CONFLICT', 'The default account cannot be deleted.', 409)
        }
        if (toCents(existing.currentBalance) !== 0n) {
            throw new AppError('CONFLICT', 'Only accounts with a zero balance can be deleted', 409)
        }

        const deleted = await deleteForUser(id, profile.id, tx)
        if (!deleted) {
            throw new AppError('NOT_FOUND', 'Account not found', 404)
        }

        return serializeAccount(deleted)
    })
}
