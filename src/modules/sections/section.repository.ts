import { Prisma, type PrismaClient } from '../../generated/prisma/client.js'
import { prisma } from '../../db/prisma.js'

type SectionQueryClient = PrismaClient | Prisma.TransactionClient

const uniqueCategoryName = (name: string, names: Set<string>) => {
    if (!names.has(name)) return name

    for (let suffix = 2; ; suffix += 1) {
        const ending = ` (${suffix})`
        const candidate = `${name.slice(0, 80 - ending.length)}${ending}`
        if (!names.has(candidate)) return candidate
    }
}

export const findManyByUserProfileId = async (
    userProfileId: string,
    options: {
        includeCategories: boolean
        cursor?: string
        limit: number
    },
) => {
    const items = await prisma.section.findMany({
        where: { userProfileId },
        orderBy: { name: 'asc' },
        take: options.limit + 1,
        ...(options.cursor ? { cursor: { id: options.cursor }, skip: 1 } : {}),
        ...(options.includeCategories
            ? {
                  include: {
                      categories: { orderBy: { name: 'asc' } },
                  },
              }
            : {}),
    })

    const hasNextPage = items.length > options.limit
    const data = hasNextPage ? items.slice(0, options.limit) : items
    const lastId = data.at(-1)?.id ?? null
    return { items: data, nextCursor: hasNextPage ? lastId : null }
}

export const findByIdForUser = async (
    id: string,
    userProfileId: string,
    options?: { includeCategories: boolean },
    db: SectionQueryClient = prisma,
) => {
    return db.section.findFirst({
        where: { id, userProfileId },
        ...(options?.includeCategories
            ? {
                  include: {
                      categories: { orderBy: { name: 'asc' } },
                  },
              }
            : {}),
    })
}

export const findOtherSectionForUser = async (
    userProfileId: string,
    db: SectionQueryClient = prisma,
) => {
    return db.section.findFirst({
        where: { userProfileId, systemKey: 'OTHER' },
    })
}

export const createForUser = async (
    userProfileId: string,
    data: { name: string; color: string },
) => {
    return prisma.section.create({
        data: {
            userProfileId,
            name: data.name,
            color: data.color,
        },
    })
}

export const updateForUser = async (
    id: string,
    userProfileId: string,
    data: Prisma.SectionUpdateInput,
) => {
    try {
        return await prisma.section.update({
            where: { id, userProfileId },
            data,
        })
    } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2025') {
            return null
        }
        throw e
    }
}

export const deleteAndMoveCategoriesForUser = async (id: string, userProfileId: string) => {
    return prisma.$transaction(async (tx) => {
        const otherSection = await findOtherSectionForUser(userProfileId, tx)
        if (!otherSection) throw new Error('The default Other section is missing')

        const sectionIds = [id, otherSection.id].sort()
        await tx.$queryRaw`
            SELECT "id"
            FROM "Section"
            WHERE "userProfileId" = ${userProfileId}
              AND "id" IN (${Prisma.join(sectionIds)})
            ORDER BY "id"
            FOR UPDATE
        `

        const section = await tx.section.findFirst({ where: { id, userProfileId } })
        if (!section) return null

        const categories = await tx.category.findMany({
            where: { sectionId: id, userProfileId },
            orderBy: [{ name: 'asc' }, { id: 'asc' }],
        })
        if (categories.some((category) => category.systemKey !== null)) {
            throw new Error('A protected category cannot be moved out of the Other section')
        }

        const names = new Set(
            (
                await tx.category.findMany({
                    where: { sectionId: otherSection.id, userProfileId },
                    select: { name: true },
                })
            ).map((category) => category.name),
        )

        for (const category of categories) {
            const name = uniqueCategoryName(category.name, names)
            await tx.category.update({
                where: { id: category.id, userProfileId },
                data: { sectionId: otherSection.id, name },
            })
            names.add(name)
        }

        return tx.section.delete({ where: { id, userProfileId } })
    })
}

export const findDuplicateByName = async (
    userProfileId: string,
    name: string,
    excludeId?: string,
) => {
    return prisma.section.findFirst({
        where: {
            userProfileId,
            name,
            ...(excludeId ? { id: { not: excludeId } } : {}),
        },
    })
}
