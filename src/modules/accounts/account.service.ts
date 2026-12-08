import type { Account } from '@prisma/client'
import type { AuthUser } from '../../types/app.js'
import { AppError } from '../../shared/errors/AppError.js'
import { getOrCreateUserProfile } from '../auth/auth.service.js'
import {
    archiveForUser,
    createForUser,
    findByIdForUser,
    findDuplicateByName,
    findManyByUserProfileId,
    updateForUser,
} from './account.repository.js'
import type {
    CreateAccountInput,
    GetAccountsQueryInput,
    UpdateAccountInput,
} from './account.schema.js'

const serializeAccount = (account: Account) => {
    return {
        ...account,
        currentBalance: Number(account.currentBalance),
        goal: account.goal !== null ? Number(account.goal) : null,
    }
}

export const listAccounts = async (authUser: AuthUser, query: GetAccountsQueryInput) => {
    const profile = await getOrCreateUserProfile(authUser)
    const accounts = await findManyByUserProfileId(profile.id, {
        includeArchived: query.includeArchived,
    })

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

    const existing = await findByIdForUser(id, profile.id)
    if (!existing) {
        throw new AppError('NOT_FOUND', 'Account not found', 404)
    }

    if (input.name) {
        const duplicate = await findDuplicateByName(profile.id, input.name, id)
        if (duplicate) {
            throw new AppError('CONFLICT', 'Account name already exists', 409)
        }
    }

    const updated = await updateForUser(id, profile.id, {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.currentBalance !== undefined ? { currentBalance: input.currentBalance } : {}),
        ...(input.goal !== undefined ? { goal: input.goal } : {}),
        ...(input.color !== undefined ? { color: input.color } : {}),
        ...(input.icon !== undefined ? { icon: input.icon } : {}),
    })

    if (!updated) {
        throw new AppError('NOT_FOUND', 'Account not found', 404)
    }

    return serializeAccount(updated)
}

export const archiveAccount = async (authUser: AuthUser, id: string) => {
    const profile = await getOrCreateUserProfile(authUser)

    const existing = await findByIdForUser(id, profile.id)
    if (!existing) {
        throw new AppError('NOT_FOUND', 'Account not found', 404)
    }

    const archived = await archiveForUser(id, profile.id)
    if (!archived) {
        throw new AppError('NOT_FOUND', 'Account not found', 404)
    }

    return serializeAccount(archived)
}
