import type { Prisma } from '../../generated/prisma/client.js'
import { prisma } from '../../db/prisma.js'
import type { UpdateProfileInput } from './profile.schema.js'

const DEFAULT_ACCOUNT_NAME = 'Main account'
const MAX_ACCOUNT_NAME_LENGTH = 80

const getAvailableDefaultAccountName = async (
    tx: Prisma.TransactionClient,
    userProfileId: string,
) => {
    const existingDefault = await tx.account.findUnique({
        where: {
            userProfileId_systemKey: {
                userProfileId,
                systemKey: 'DEFAULT',
            },
        },
        select: { id: true },
    })
    if (existingDefault) return DEFAULT_ACCOUNT_NAME

    const existingNames = new Set(
        (
            await tx.account.findMany({
                where: { userProfileId },
                select: { name: true },
            })
        ).map(({ name }) => name),
    )
    if (!existingNames.has(DEFAULT_ACCOUNT_NAME)) return DEFAULT_ACCOUNT_NAME

    for (let suffix = 2; ; suffix += 1) {
        const suffixText = ` (${suffix})`
        const candidate = `${DEFAULT_ACCOUNT_NAME.slice(0, MAX_ACCOUNT_NAME_LENGTH - suffixText.length)}${suffixText}`
        if (!existingNames.has(candidate)) return candidate
    }
}

export const upsertProfileWithDefaults = async (authUserId: string, email: string | null) => {
    return prisma.$transaction(async (tx) => {
        const profile = await tx.userProfile.upsert({
            where: { authUserId },
            update: { email },
            create: { authUserId, email },
        })

        const otherSection = await tx.section.upsert({
            where: {
                userProfileId_systemKey: {
                    userProfileId: profile.id,
                    systemKey: 'OTHER',
                },
            },
            update: {},
            create: {
                userProfileId: profile.id,
                name: 'Other',
                color: 'secondary',
                systemKey: 'OTHER',
            },
        })

        await tx.category.upsert({
            where: {
                userProfileId_systemKey: {
                    userProfileId: profile.id,
                    systemKey: 'UNCATEGORIZED',
                },
            },
            update: {},
            create: {
                userProfileId: profile.id,
                sectionId: otherSection.id,
                name: 'Uncategorized',
                icon: 'coins',
                systemKey: 'UNCATEGORIZED',
            },
        })

        const accountName = await getAvailableDefaultAccountName(tx, profile.id)
        await tx.account.upsert({
            where: {
                userProfileId_systemKey: {
                    userProfileId: profile.id,
                    systemKey: 'DEFAULT',
                },
            },
            update: {},
            create: {
                userProfileId: profile.id,
                name: accountName,
                currentBalance: 0,
                goal: null,
                color: 'primary',
                icon: 'wallet',
                systemKey: 'DEFAULT',
            },
        })

        return profile
    })
}

export const findByAuthUserId = async (authUserId: string) => {
    return prisma.userProfile.findUnique({ where: { authUserId } })
}

export const updateByAuthUserId = async (authUserId: string, input: UpdateProfileInput) => {
    return prisma.userProfile.update({
        where: { authUserId },
        data: {
            ...(input.firstName !== undefined ? { firstName: input.firstName } : {}),
            ...(input.lastName !== undefined ? { lastName: input.lastName } : {}),
            ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
            ...(input.preferredCurrency !== undefined
                ? { preferredCurrency: input.preferredCurrency }
                : {}),
        },
    })
}
