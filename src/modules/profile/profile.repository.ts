import { prisma } from '../../db/prisma.js'
import type { UpdateProfileInput } from './profile.schema.js'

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
