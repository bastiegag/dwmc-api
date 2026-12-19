import { beforeAll, beforeEach, afterAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { prisma } from '../db/prisma.js'
import { AppError } from '../shared/errors/AppError.js'
import { getMonthlySummary } from '../modules/summary/summary.service.js'
import {
    createAccount,
    deleteAccount,
    getAccountById,
    updateAccount,
} from '../modules/accounts/account.service.js'
import {
    createBudget,
    deleteBudget,
    listBudgets,
    updateBudget,
} from '../modules/budgets/budget.service.js'
import {
    createBudgetSection,
    deleteBudgetSection,
    listBudgetSections,
    updateBudgetSection,
} from '../modules/budget-sections/budget-section.service.js'
import {
    createCategory,
    deleteCategory,
    updateCategory,
} from '../modules/categories/category.service.js'
import { createSection, deleteSection, updateSection } from '../modules/sections/section.service.js'
import { getOrCreateUserProfile } from '../modules/auth/auth.service.js'
import {
    createTransaction,
    deleteTransaction,
    getTransactionOverview,
    listTransactions,
    updateTransaction,
} from '../modules/transactions/transaction.service.js'
import type { AuthUser } from '../types/app.js'
import { assertSafeIntegrationDatabase } from './database-safety.js'

const userOne: AuthUser = { id: 'integration-user-1', email: 'one@example.com' }
const userTwo: AuthUser = { id: 'integration-user-2', email: 'two@example.com' }

const clearDatabase = async () => {
    assertSafeIntegrationDatabase({
        databaseUrl: process.env['DATABASE_URL'],
        integrationFlag: process.env['DWMC_INTEGRATION_TEST'],
        nodeEnv: process.env['NODE_ENV'],
    })
    await prisma.$transaction([
        prisma.transaction.deleteMany(),
        prisma.budget.deleteMany(),
        prisma.budgetSection.deleteMany(),
        prisma.category.deleteMany(),
        prisma.section.deleteMany(),
        prisma.account.deleteMany(),
        prisma.userProfile.deleteMany(),
    ])
}

describe('PostgreSQL persistence and domain integration', () => {
    beforeAll(async () => {
        assertSafeIntegrationDatabase({
            databaseUrl: process.env['DATABASE_URL'],
            integrationFlag: process.env['DWMC_INTEGRATION_TEST'],
            nodeEnv: process.env['NODE_ENV'],
        })
        await prisma.$queryRaw`SELECT 1`
    })

    beforeEach(clearDatabase)

    afterAll(async () => {
        await clearDatabase()
        await prisma.$disconnect()
    })

    it('uses the configured schema for raw SQL', async () => {
        const configuredSchema =
            new URL(process.env['DATABASE_URL']!).searchParams.get('schema') ?? 'public'
        const result = await prisma.$queryRaw<Array<{ schema: string }>>`
            SELECT current_schema() AS schema
        `

        expect(result[0]?.schema).toBe(configuredSchema)
    })

    it('keeps profiles and their resources isolated', async () => {
        const accountOne = await createAccount(userOne, {
            name: 'One account',
            color: '#000000',
            icon: 'wallet',
        })
        const accountTwo = await createAccount(userTwo, {
            name: 'Two account',
            color: '#ffffff',
            icon: 'wallet',
        })

        const profileOne = await prisma.userProfile.findUnique({
            where: { authUserId: userOne.id },
            include: { accounts: true },
        })
        const profileTwo = await prisma.userProfile.findUnique({
            where: { authUserId: userTwo.id },
            include: { accounts: true },
        })

        expect(
            profileOne?.accounts.filter(({ systemKey }) => systemKey === null).map(({ id }) => id),
        ).toEqual([accountOne.id])
        expect(
            profileTwo?.accounts.filter(({ systemKey }) => systemKey === null).map(({ id }) => id),
        ).toEqual([accountTwo.id])
        expect(
            profileOne?.accounts.filter(({ systemKey }) => systemKey === 'DEFAULT'),
        ).toHaveLength(1)
        expect(
            profileTwo?.accounts.filter(({ systemKey }) => systemKey === 'DEFAULT'),
        ).toHaveLength(1)
        expect(
            await prisma.account.findFirst({
                where: { id: accountTwo.id, userProfileId: profileOne?.id },
            }),
        ).toBeNull()
    })

    it('provisions protected default classification records exactly once', async () => {
        const [profile, concurrentProfile] = await Promise.all([
            getOrCreateUserProfile(userOne),
            getOrCreateUserProfile(userOne),
        ])
        expect(concurrentProfile.id).toBe(profile.id)

        const sections = await prisma.section.findMany({
            where: { userProfileId: profile.id },
            include: { categories: true },
        })
        const otherSections = sections.filter((section) => section.systemKey === 'OTHER')
        expect(otherSections).toHaveLength(1)
        expect(otherSections[0]?.name).toBe('Other')

        const uncategorized = await prisma.category.findMany({
            where: { userProfileId: profile.id, systemKey: 'UNCATEGORIZED' },
        })
        expect(uncategorized).toHaveLength(1)
        expect(uncategorized[0]).toMatchObject({
            name: 'Uncategorized',
            icon: 'coins',
            sectionId: otherSections[0]?.id,
        })

        const defaultAccounts = await prisma.account.findMany({
            where: { userProfileId: profile.id, systemKey: 'DEFAULT' },
        })
        expect(defaultAccounts).toHaveLength(1)
        const defaultAccount = defaultAccounts[0]!
        expect(defaultAccount).toMatchObject({
            name: 'Main account',
            goal: null,
            color: 'primary',
            icon: 'wallet',
        })
        expect(Number(defaultAccount.currentBalance)).toBe(0)

        const customized = await updateAccount(userOne, defaultAccount.id, {
            name: 'Everyday',
            currentBalance: 42.5,
            goal: 500,
            color: 'success',
            icon: 'bank',
        })
        expect(customized).toMatchObject({ id: defaultAccount.id, isSystem: true })
        await getOrCreateUserProfile(userOne)
        const persistedDefault = await prisma.account.findUnique({
            where: { id: defaultAccount.id },
        })
        expect(persistedDefault).toMatchObject({
            id: defaultAccount.id,
            userProfileId: profile.id,
            name: 'Everyday',
            color: 'success',
            icon: 'bank',
            systemKey: 'DEFAULT',
        })
        expect(Number(persistedDefault?.currentBalance)).toBe(42.5)
        expect(Number(persistedDefault?.goal)).toBe(500)

        const renamedSection = await updateSection(userOne, otherSections[0]!.id, {
            name: 'Renamed',
        })
        expect(renamedSection).toMatchObject({
            id: otherSections[0]!.id,
            name: 'Renamed',
            isSystem: true,
        })
        await expect(deleteSection(userOne, otherSections[0]!.id)).rejects.toMatchObject({
            statusCode: 409,
        } satisfies Partial<AppError>)
        const renamedCategory = await updateCategory(userOne, uncategorized[0]!.id, {
            name: 'Default category',
            icon: 'gift',
            sectionId: otherSections[0]!.id,
        })
        expect(renamedCategory).toMatchObject({
            id: uncategorized[0]!.id,
            name: 'Default category',
            icon: 'gift',
            sectionId: otherSections[0]!.id,
            isSystem: true,
        })
        const alternateSection = await createSection(userOne, {
            name: 'Alternate default section target',
            color: 'info',
        })
        await expect(
            updateCategory(userOne, uncategorized[0]!.id, { sectionId: alternateSection.id }),
        ).rejects.toMatchObject({ statusCode: 409 } satisfies Partial<AppError>)
        await expect(deleteCategory(userOne, uncategorized[0]!.id)).rejects.toMatchObject({
            statusCode: 409,
        } satisfies Partial<AppError>)
    })

    it('provisions a missing default account without promoting or changing an ordinary account', async () => {
        const profile = await prisma.userProfile.create({
            data: {
                authUserId: 'legacy-account-name-user',
                accounts: {
                    create: {
                        id: 'default-account-legacy-account-name-user',
                        name: 'Main account',
                        currentBalance: 123.45,
                        goal: 600,
                        color: 'warning',
                        icon: 'cash',
                    },
                },
            },
            include: { accounts: true },
        })
        const ordinaryAccount = profile.accounts[0]!

        await getOrCreateUserProfile({
            id: profile.authUserId,
            email: 'legacy@example.com',
        })
        const provisioned = await prisma.account.findMany({
            where: { userProfileId: profile.id },
            orderBy: { name: 'asc' },
        })

        expect(provisioned).toHaveLength(2)
        const preservedOrdinary = provisioned.find(({ id }) => id === ordinaryAccount.id)
        expect(preservedOrdinary).toMatchObject({
            id: ordinaryAccount.id,
            name: 'Main account',
            color: 'warning',
            icon: 'cash',
            systemKey: null,
        })
        expect(Number(preservedOrdinary?.goal)).toBe(600)
        expect(Number(preservedOrdinary?.currentBalance)).toBe(123.45)
        const defaultAccount = provisioned.find(({ systemKey }) => systemKey === 'DEFAULT')
        expect(defaultAccount).toMatchObject({
            name: 'Main account (2)',
            goal: null,
            color: 'primary',
            icon: 'wallet',
        })
        expect(Number(defaultAccount?.currentBalance)).toBe(0)

        await getOrCreateUserProfile({ id: profile.authUserId })
        expect(
            await prisma.account.count({
                where: { userProfileId: profile.id, systemKey: 'DEFAULT' },
            }),
        ).toBe(1)
    })

    it('backfills legacy profiles with collision-safe IDs and names', async () => {
        const migrationPath = new URL(
            '../../prisma/migrations/20261211120000_add_protected_default_account/migration.sql',
            import.meta.url,
        )
        const migrationSql = readFileSync(migrationPath, 'utf8')
        const backfillStart = migrationSql.indexOf('DO $$')
        if (backfillStart < 0) throw new Error('Default account backfill block is missing')
        const ddlStatements = migrationSql
            .slice(0, backfillStart)
            .split(';')
            .map((statement) => statement.trim())
            .filter(Boolean)
        const backfillSql = migrationSql.slice(backfillStart).trim()
        const schemaName = `account_backfill_${randomUUID().replaceAll('-', '')}`

        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`CREATE SCHEMA "${schemaName}"`)
            await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schemaName}"`)
            await tx.$executeRawUnsafe('CREATE TABLE "UserProfile" ("id" TEXT PRIMARY KEY)')
            await tx.$executeRawUnsafe(`
                CREATE TABLE "Account" (
                    "id" TEXT PRIMARY KEY,
                    "userProfileId" TEXT NOT NULL,
                    "name" TEXT NOT NULL,
                    "currentBalance" DECIMAL(12, 2) NOT NULL DEFAULT 0,
                    "goal" DECIMAL(12, 2),
                    "color" TEXT NOT NULL,
                    "icon" TEXT NOT NULL,
                    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    "updatedAt" TIMESTAMP(3) NOT NULL,
                    UNIQUE ("userProfileId", "name")
                )
            `)
            await tx.$executeRawUnsafe(`
                CREATE TABLE "Transaction" (
                    "id" TEXT PRIMARY KEY,
                    "accountId" TEXT REFERENCES "Account"("id") ON DELETE SET NULL
                )
            `)
            await tx.$executeRaw`
                INSERT INTO "UserProfile" ("id")
                VALUES ('legacy-account-name-user'), ('empty-legacy-user')
            `
            await tx.$executeRaw`
                INSERT INTO "Account" (
                    "id", "userProfileId", "name", "currentBalance", "goal",
                    "color", "icon", "createdAt", "updatedAt"
                )
                VALUES (
                    'default-account-legacy-account-name-user',
                    'legacy-account-name-user',
                    'Main account',
                    123.45,
                    600,
                    'warning',
                    'cash',
                    CURRENT_TIMESTAMP,
                    CURRENT_TIMESTAMP
                )
            `
            await tx.$executeRaw`
                INSERT INTO "Transaction" ("id", "accountId")
                VALUES ('legacy-transaction', 'default-account-legacy-account-name-user')
            `
            for (const statement of ddlStatements) {
                await tx.$executeRawUnsafe(statement)
            }
            await tx.$executeRawUnsafe(backfillSql)

            const existing = await tx.$queryRaw<
                Array<{
                    id: string
                    name: string
                    currentBalance: string
                    goal: string | null
                    color: string
                    icon: string
                    systemKey: string | null
                }>
            >`
                SELECT
                    "id",
                    "name",
                    "currentBalance"::text AS "currentBalance",
                    "goal"::text AS "goal",
                    "color",
                    "icon",
                    "systemKey"
                FROM "Account"
                WHERE "userProfileId" = 'legacy-account-name-user'
                ORDER BY "name"
            `
            expect(existing).toHaveLength(2)
            expect(existing).toContainEqual(
                expect.objectContaining({
                    id: 'default-account-legacy-account-name-user',
                    name: 'Main account',
                    currentBalance: '123.45',
                    goal: '600.00',
                    color: 'warning',
                    icon: 'cash',
                    systemKey: null,
                }),
            )
            expect(existing.find(({ systemKey }) => systemKey === 'DEFAULT')).toMatchObject({
                id: 'default-account-legacy-account-name-user-2',
                name: 'Main account (2)',
                currentBalance: '0.00',
                goal: null,
                color: 'primary',
                icon: 'wallet',
                systemKey: 'DEFAULT',
            })

            const emptyProfile = await tx.$queryRaw<
                Array<{ id: string; name: string; systemKey: string }>
            >`
                SELECT "id", "name", "systemKey"
                FROM "Account"
                WHERE "userProfileId" = 'empty-legacy-user'
            `
            expect(emptyProfile).toEqual([
                expect.objectContaining({
                    id: 'default-account-empty-legacy-user',
                    name: 'Main account',
                    systemKey: 'DEFAULT',
                }),
            ])
            expect(
                await tx.$queryRaw<Array<{ accountId: string | null }>>`
                    SELECT "accountId"
                    FROM "Transaction"
                    WHERE "id" = 'legacy-transaction'
                `,
            ).toEqual([{ accountId: 'default-account-legacy-account-name-user' }])
            await tx.$executeRawUnsafe(`DROP SCHEMA "${schemaName}" CASCADE`)
        })
    })

    it('deletes only zero-balance accounts and keeps transactions with null account references', async () => {
        const account = await createAccount(userOne, {
            name: 'Zero balance',
            color: 'primary',
            icon: 'wallet',
        })
        await createTransaction(userOne, {
            type: 'INCOME',
            amount: 25,
            date: '2026-11-02',
            accountId: account.id,
            note: null,
        })
        const expense = await createTransaction(userOne, {
            type: 'EXPENSE',
            amount: 25,
            date: '2026-11-03',
            accountId: account.id,
            categoryId: null,
            merchant: null,
            note: null,
        })
        expect((await getAccountById(userOne, account.id)).currentBalance).toBe(0)

        const deleted = await deleteAccount(userOne, account.id)
        expect(deleted.currentBalance).toBe(0)
        expect(await prisma.account.findUnique({ where: { id: account.id } })).toBeNull()
        expect(await prisma.transaction.findUnique({ where: { id: expense.id } })).toMatchObject({
            accountId: null,
            type: 'EXPENSE',
        })

        const summary = await getMonthlySummary(userOne, { month: '2026-11' })
        expect(summary.totals).toMatchObject({
            incomeTotal: 25,
            expenseTotal: 25,
            transactionCount: 2,
        })
        const overview = await getTransactionOverview(userOne, { month: '2026-11' })
        expect(overview.totals).toMatchObject({
            incomeTotal: 25,
            expenseTotal: 25,
            transactionCount: 2,
        })
        expect(overview.expenseBreakdown).toEqual([
            expect.objectContaining({
                categoryId: expect.any(String),
                total: 25,
                transactionCount: 1,
            }),
        ])

        const nonzero = await createAccount(userOne, {
            name: 'Nonzero balance',
            currentBalance: -0.01,
            color: 'secondary',
            icon: 'wallet',
        })
        await expect(deleteAccount(userOne, nonzero.id)).rejects.toMatchObject({
            statusCode: 409,
        } satisfies Partial<AppError>)
        expect(await prisma.account.findUnique({ where: { id: nonzero.id } })).not.toBeNull()
    })

    it('protects the renamed default account from deletion at every balance', async () => {
        const profile = await getOrCreateUserProfile(userOne)
        const defaultAccount = await prisma.account.findFirstOrThrow({
            where: { userProfileId: profile.id, systemKey: 'DEFAULT' },
        })
        await updateAccount(userOne, defaultAccount.id, { name: 'Renamed default account' })

        for (const currentBalance of [0, 100, -100]) {
            await updateAccount(userOne, defaultAccount.id, { currentBalance })
            await expect(deleteAccount(userOne, defaultAccount.id)).rejects.toMatchObject({
                statusCode: 409,
                message: 'The default account cannot be deleted.',
            } satisfies Partial<AppError>)
            expect(
                await prisma.account.findUnique({ where: { id: defaultAccount.id } }),
            ).not.toBeNull()
        }
    })

    it('moves section categories into Other with deterministic names and preserved references', async () => {
        const profile = await getOrCreateUserProfile(userOne)
        const otherSection = await prisma.section.findFirst({
            where: { userProfileId: profile.id, systemKey: 'OTHER' },
        })
        if (!otherSection) throw new Error('Missing default Other section')

        const sourceSection = await createSection(userOne, {
            name: 'Food',
            color: 'success',
        })
        await createCategory(userOne, {
            name: 'Groceries',
            icon: 'shopping-cart',
            sectionId: otherSection.id,
        })
        const groceries = await createCategory(userOne, {
            name: 'Groceries',
            icon: 'shopping-cart',
            sectionId: sourceSection.id,
        })
        const account = await createAccount(userOne, {
            name: 'Section delete account',
            color: 'primary',
            icon: 'wallet',
        })
        const budgetSection = await createBudgetSection(userOne, {
            name: 'November',
            month: '2026-11',
        })
        await createBudget(userOne, {
            categoryId: groceries.id,
            budgetSectionId: budgetSection.id,
            month: '2026-11',
            amount: 100,
        })
        const transaction = await createTransaction(userOne, {
            type: 'EXPENSE',
            amount: 10,
            date: '2026-11-04',
            accountId: account.id,
            categoryId: groceries.id,
            merchant: null,
            note: null,
        })

        await deleteSection(userOne, sourceSection.id)

        expect(await prisma.section.findUnique({ where: { id: sourceSection.id } })).toBeNull()
        expect(await prisma.category.findUnique({ where: { id: groceries.id } })).toMatchObject({
            name: 'Groceries (2)',
            sectionId: otherSection.id,
        })
        expect(
            await prisma.transaction.findUnique({ where: { id: transaction.id } }),
        ).toMatchObject({ categoryId: groceries.id })
        expect(await prisma.budget.count({ where: { categoryId: groceries.id } })).toBe(1)
    })

    it('reassigns transactions and deletes budgets when deleting a category', async () => {
        const profile = await getOrCreateUserProfile(userOne)
        const defaultCategory = await prisma.category.findFirst({
            where: { userProfileId: profile.id, systemKey: 'UNCATEGORIZED' },
        })
        if (!defaultCategory) throw new Error('Missing default Uncategorized category')

        const section = await createSection(userOne, { name: 'Travel', color: 'info' })
        const category = await createCategory(userOne, {
            name: 'Flights',
            icon: 'plane',
            sectionId: section.id,
        })
        const account = await createAccount(userOne, {
            name: 'Category delete account',
            color: 'primary',
            icon: 'wallet',
        })
        const budgetSection = await createBudgetSection(userOne, {
            name: 'December',
            month: '2026-12',
        })
        await createBudget(userOne, {
            categoryId: category.id,
            budgetSectionId: budgetSection.id,
            month: '2026-12',
            amount: 200,
        })
        const transaction = await createTransaction(userOne, {
            type: 'EXPENSE',
            amount: 45,
            date: '2026-12-05',
            accountId: account.id,
            categoryId: category.id,
            merchant: null,
            note: null,
        })

        await deleteCategory(userOne, category.id)

        expect(await prisma.category.findUnique({ where: { id: category.id } })).toBeNull()
        expect(
            await prisma.transaction.findUnique({ where: { id: transaction.id } }),
        ).toMatchObject({ categoryId: defaultCategory.id })
        expect(await prisma.budget.count({ where: { categoryId: category.id } })).toBe(0)
    })

    it('releases the category-month budget uniqueness key after permanent deletion', async () => {
        const section = await createSection(userOne, { name: 'Budget test', color: 'primary' })
        const category = await createCategory(userOne, {
            name: 'Household',
            icon: 'house',
            sectionId: section.id,
        })
        const budgetSection = await createBudgetSection(userOne, {
            name: 'January',
            month: '2027-01',
        })
        const budgetInput = {
            categoryId: category.id,
            budgetSectionId: budgetSection.id,
            month: '2027-01',
            amount: 50,
        }
        const budget = await createBudget(userOne, budgetInput)
        await deleteBudget(userOne, budget.id)
        const replacement = await createBudget(userOne, budgetInput)

        expect(replacement.category.id).toBe(category.id)
        expect(await prisma.budget.count({ where: { categoryId: category.id } })).toBe(1)
    })

    it('rejects cross-user transaction references before persistence', async () => {
        const accountOne = await createAccount(userOne, {
            name: 'One account',
            color: '#000000',
            icon: 'wallet',
        })
        const accountTwo = await createAccount(userTwo, {
            name: 'Two account',
            color: '#ffffff',
            icon: 'wallet',
        })

        await expect(
            createTransaction(userOne, {
                type: 'TRANSFER',
                amount: 10,
                date: '2026-11-01',
                fromAccountId: accountOne.id,
                toAccountId: accountTwo.id,
                note: null,
            }),
        ).rejects.toMatchObject({ statusCode: 404 } satisfies Partial<AppError>)
        expect(await prisma.transaction.count()).toBe(0)
    })

    it('rejects cross-user mutations without changing persisted resources or balances', async () => {
        const profileOne = await getOrCreateUserProfile(userOne)
        const profileTwo = await getOrCreateUserProfile(userTwo)
        const profileIds = [profileOne.id, profileTwo.id]

        const accountOne = await createAccount(userOne, {
            name: 'Owner checking',
            currentBalance: 500,
            goal: 900,
            color: 'primary',
            icon: 'wallet',
        })
        const savingsOne = await createAccount(userOne, {
            name: 'Owner savings',
            currentBalance: 200,
            color: 'success',
            icon: 'bank',
        })
        const deletableAccount = await createAccount(userOne, {
            name: 'Eligible empty account',
            currentBalance: 0,
            color: 'secondary',
            icon: 'wallet',
        })
        const accountTwo = await createAccount(userTwo, {
            name: 'Other checking',
            currentBalance: 700,
            color: 'secondary',
            icon: 'wallet',
        })
        const savingsTwo = await createAccount(userTwo, {
            name: 'Other savings',
            currentBalance: 300,
            color: 'info',
            icon: 'bank',
        })

        const sectionOne = await createSection(userOne, {
            name: 'Owner section',
            color: 'primary',
        })
        const sectionTwo = await createSection(userTwo, {
            name: 'Other section',
            color: 'secondary',
        })
        const categoryOne = await createCategory(userOne, {
            name: 'Owner category',
            icon: 'food',
            sectionId: sectionOne.id,
        })
        const categoryTwo = await createCategory(userTwo, {
            name: 'Other category',
            icon: 'gift',
            sectionId: sectionTwo.id,
        })
        const budgetSectionOne = await createBudgetSection(userOne, {
            name: 'Owner plan',
            month: '2026-12',
        })
        const budgetSectionTwo = await createBudgetSection(userTwo, {
            name: 'Other plan',
            month: '2026-12',
        })
        const budgetOne = await createBudget(userOne, {
            categoryId: categoryOne.id,
            budgetSectionId: budgetSectionOne.id,
            month: '2026-12',
            amount: 300,
        })
        const budgetTwo = await createBudget(userTwo, {
            categoryId: categoryTwo.id,
            budgetSectionId: budgetSectionTwo.id,
            month: '2026-12',
            amount: 400,
        })
        const expenseOne = await createTransaction(userOne, {
            type: 'EXPENSE',
            amount: 25,
            date: '2026-12-10',
            accountId: accountOne.id,
            categoryId: categoryOne.id,
            merchant: 'Owner market',
            note: 'Original expense',
        })
        const transferOne = await createTransaction(userOne, {
            type: 'TRANSFER',
            amount: 50,
            date: '2026-12-11',
            fromAccountId: accountOne.id,
            toAccountId: savingsOne.id,
            note: 'Original transfer',
        })

        const readPersistedState = async () => {
            const [accounts, transactions, sections, categories, budgetSections, budgets] =
                await Promise.all([
                    prisma.account.findMany({
                        where: { userProfileId: { in: profileIds } },
                        orderBy: { id: 'asc' },
                        select: {
                            id: true,
                            userProfileId: true,
                            name: true,
                            currentBalance: true,
                            goal: true,
                        },
                    }),
                    prisma.transaction.findMany({
                        where: { userProfileId: { in: profileIds } },
                        orderBy: { id: 'asc' },
                        select: {
                            id: true,
                            userProfileId: true,
                            type: true,
                            amount: true,
                            date: true,
                            accountId: true,
                            fromAccountId: true,
                            toAccountId: true,
                            categoryId: true,
                            note: true,
                        },
                    }),
                    prisma.section.findMany({
                        where: { userProfileId: { in: profileIds } },
                        orderBy: { id: 'asc' },
                        select: { id: true, userProfileId: true, name: true, systemKey: true },
                    }),
                    prisma.category.findMany({
                        where: { userProfileId: { in: profileIds } },
                        orderBy: { id: 'asc' },
                        select: {
                            id: true,
                            userProfileId: true,
                            name: true,
                            sectionId: true,
                            systemKey: true,
                        },
                    }),
                    prisma.budgetSection.findMany({
                        where: { userProfileId: { in: profileIds } },
                        orderBy: { id: 'asc' },
                        select: { id: true, userProfileId: true, name: true, month: true },
                    }),
                    prisma.budget.findMany({
                        where: { userProfileId: { in: profileIds } },
                        orderBy: { id: 'asc' },
                        select: {
                            id: true,
                            userProfileId: true,
                            categoryId: true,
                            budgetSectionId: true,
                            month: true,
                            amount: true,
                        },
                    }),
                ])

            return {
                accounts: accounts.map((account) => ({
                    ...account,
                    currentBalance: account.currentBalance.toString(),
                    goal: account.goal?.toString() ?? null,
                })),
                transactions: transactions.map((transaction) => ({
                    ...transaction,
                    amount: transaction.amount.toString(),
                    date: transaction.date.toISOString(),
                })),
                sections,
                categories,
                budgetSections,
                budgets: budgets.map((budget) => ({
                    ...budget,
                    amount: budget.amount.toString(),
                })),
            }
        }

        const before = await readPersistedState()
        const expectUnchangedAfter = async (operation: Promise<unknown>, statusCode = 404) => {
            await expect(operation).rejects.toMatchObject({
                statusCode,
            } satisfies Partial<AppError>)
            expect(await readPersistedState()).toEqual(before)
        }

        await expectUnchangedAfter(
            updateAccount(userTwo, accountOne.id, {
                name: 'Unauthorized account name',
                currentBalance: 999,
                goal: 999,
            }),
        )
        await expectUnchangedAfter(deleteAccount(userTwo, deletableAccount.id))

        await expectUnchangedAfter(
            updateTransaction(userTwo, expenseOne.id, {
                amount: 999,
                accountId: accountTwo.id,
                categoryId: categoryTwo.id,
            }),
        )
        await expectUnchangedAfter(deleteTransaction(userTwo, transferOne.id))

        await expectUnchangedAfter(
            updateTransaction(userOne, expenseOne.id, { accountId: accountTwo.id }),
        )
        await expectUnchangedAfter(
            updateTransaction(userOne, expenseOne.id, { categoryId: categoryTwo.id }),
        )
        await expectUnchangedAfter(
            updateTransaction(userOne, transferOne.id, {
                fromAccountId: accountTwo.id,
                toAccountId: savingsTwo.id,
            }),
        )
        await expectUnchangedAfter(
            createTransaction(userOne, {
                type: 'TRANSFER',
                amount: 10,
                date: '2026-12-12',
                fromAccountId: accountOne.id,
                toAccountId: accountTwo.id,
                note: null,
            }),
        )
        await expectUnchangedAfter(
            createTransaction(userOne, {
                type: 'EXPENSE',
                amount: 10,
                date: '2026-12-12',
                accountId: accountOne.id,
                categoryId: categoryTwo.id,
                note: null,
            }),
        )

        await expectUnchangedAfter(
            createCategory(userOne, {
                name: 'Cross-user category',
                icon: 'food',
                sectionId: sectionTwo.id,
            }),
            400,
        )
        await expectUnchangedAfter(
            updateCategory(userOne, categoryOne.id, { sectionId: sectionTwo.id }),
            400,
        )
        await expectUnchangedAfter(
            updateCategory(userOne, categoryTwo.id, { name: 'Unauthorized category rename' }),
        )
        await expectUnchangedAfter(deleteCategory(userOne, categoryTwo.id))
        await expectUnchangedAfter(
            updateSection(userTwo, sectionOne.id, { name: 'Unauthorized section rename' }),
        )
        await expectUnchangedAfter(deleteSection(userTwo, sectionOne.id))

        await expectUnchangedAfter(
            createBudget(userOne, {
                categoryId: categoryTwo.id,
                budgetSectionId: budgetSectionOne.id,
                month: '2026-12',
                amount: 10,
            }),
        )
        await expectUnchangedAfter(
            createBudget(userOne, {
                categoryId: categoryOne.id,
                budgetSectionId: budgetSectionTwo.id,
                month: '2026-12',
                amount: 10,
            }),
        )
        await expectUnchangedAfter(
            updateBudget(userOne, budgetOne.id, { categoryId: categoryTwo.id }),
        )
        await expectUnchangedAfter(
            updateBudget(userOne, budgetOne.id, { budgetSectionId: budgetSectionTwo.id }),
        )
        await expectUnchangedAfter(updateBudget(userTwo, budgetOne.id, { amount: 999 }))
        await expectUnchangedAfter(deleteBudget(userTwo, budgetOne.id))
        await expectUnchangedAfter(
            updateBudgetSection(userTwo, budgetSectionOne.id, { name: 'Unauthorized plan rename' }),
        )
        await expectUnchangedAfter(deleteBudgetSection(userTwo, budgetSectionOne.id))

        expect(await readPersistedState()).toEqual(before)
        expect(budgetOne.id).not.toBe(budgetTwo.id)
    })

    it('preserves cents, balances, permanent deletion, and month boundaries', async () => {
        const account = await createAccount(userOne, {
            name: 'Checking',
            currentBalance: 100.1,
            color: '#000000',
            icon: 'wallet',
        })
        await createTransaction(userOne, {
            type: 'INCOME',
            amount: 0.2,
            date: '2026-11-01',
            accountId: account.id,
            note: null,
        })
        const deleted = await createTransaction(userOne, {
            type: 'EXPENSE',
            amount: 50,
            date: '2026-11-15',
            accountId: account.id,
            categoryId: null,
            merchant: null,
            note: null,
        })
        await deleteTransaction(userOne, deleted.id)
        await createTransaction(userOne, {
            type: 'INCOME',
            amount: 25,
            date: '2026-12-01',
            accountId: account.id,
            note: null,
        })

        const summary = await getMonthlySummary(userOne, { month: '2026-11', recentLimit: 10 })
        expect(summary.totals.incomeTotal).toBe(0.2)
        expect(summary.totals.expenseTotal).toBe(0)
        expect(summary.recentTransactions).toHaveLength(1)
        expect((await getAccountById(userOne, account.id)).currentBalance).toBe(125.3)

        const stored = await prisma.transaction.findMany({
            where: { userProfile: { authUserId: userOne.id } },
            orderBy: { date: 'asc' },
        })
        expect(stored.map((transaction) => transaction.amount.toString())).toEqual(['0.2', '25'])
    })

    it('keeps budget totals scoped to active expenses and categories', async () => {
        const section = await createSection(userOne, { name: 'Needs', color: '#000000' })
        const category = await createCategory(userOne, {
            name: 'Groceries',
            icon: 'cart',
            sectionId: section.id,
        })
        const account = await createAccount(userOne, {
            name: 'Checking',
            color: '#000000',
            icon: 'wallet',
        })
        const budgetSection = await createBudgetSection(userOne, {
            name: 'November plan',
            month: '2026-11',
        })
        await createBudget(userOne, {
            categoryId: category.id,
            budgetSectionId: budgetSection.id,
            month: '2026-11',
            amount: 100.1,
        })
        await createTransaction(userOne, {
            type: 'EXPENSE',
            amount: 10.1,
            date: '2026-11-30',
            accountId: account.id,
            categoryId: category.id,
            merchant: null,
            note: null,
        })

        const budgets = await listBudgets(userOne, { month: '2026-11' })
        expect(budgets[0]).toMatchObject({
            amount: 100.1,
            spent: 10.1,
            remaining: 90,
            transactionCount: 1,
        })
    })

    it('keeps budget sections independent and preserves calculations when moving budgets', async () => {
        const foodSection = await createSection(userOne, {
            name: 'Food',
            color: '#000000',
        })
        const transportSection = await createSection(userOne, {
            name: 'Transport',
            color: '#ffffff',
        })
        const groceries = await createCategory(userOne, {
            name: 'Groceries',
            icon: 'cart',
            sectionId: foodSection.id,
        })
        const transit = await createCategory(userOne, {
            name: 'Transit',
            icon: 'bus',
            sectionId: transportSection.id,
        })
        const account = await createAccount(userOne, {
            name: 'Planning account',
            color: '#000000',
            icon: 'wallet',
        })
        const planA = await createBudgetSection(userOne, {
            name: 'Essentials',
            month: '2026-11',
        })
        const planB = await createBudgetSection(userOne, {
            name: 'Flexible',
            month: '2026-11',
        })
        const emptyPlan = await createBudgetSection(userOne, {
            name: 'Empty',
            month: '2026-11',
        })
        const otherUserPlan = await createBudgetSection(userTwo, {
            name: 'Private',
            month: '2026-11',
        })

        expect(
            (await listBudgetSections(userOne, { month: '2026-11', limit: 50 })).items.map(
                ({ name }) => name,
            ),
        ).toEqual(['Empty', 'Essentials', 'Flexible'])

        await updateBudgetSection(userOne, planA.id, { name: 'Core' })
        await createTransaction(userOne, {
            type: 'EXPENSE',
            amount: 12.35,
            date: '2026-11-12',
            accountId: account.id,
            categoryId: groceries.id,
            merchant: null,
            note: null,
        })
        const groceriesBudget = await createBudget(userOne, {
            categoryId: groceries.id,
            budgetSectionId: planA.id,
            month: '2026-11',
            amount: 100,
        })
        expect(groceriesBudget).toMatchObject({
            budgetSectionId: planA.id,
            budgetSection: { id: planA.id, name: 'Core', month: '2026-11' },
            category: { section: { id: foodSection.id, name: 'Food' } },
            spent: 12.35,
            remaining: 87.65,
            transactionCount: 1,
        })

        await expect(deleteBudgetSection(userOne, planA.id)).rejects.toMatchObject({
            statusCode: 409,
        } satisfies Partial<AppError>)

        const moved = await updateBudget(userOne, groceriesBudget.id, {
            budgetSectionId: planB.id,
        })
        expect(moved).toMatchObject({
            id: groceriesBudget.id,
            budgetSectionId: planB.id,
            budgetSection: { id: planB.id, name: 'Flexible' },
            amount: 100,
            spent: 12.35,
            remaining: 87.65,
            transactionCount: 1,
            category: { section: { id: foodSection.id, name: 'Food' } },
        })

        await createBudget(userOne, {
            categoryId: transit.id,
            budgetSectionId: planB.id,
            month: '2026-11',
            amount: 25,
        })
        await expect(
            createBudget(userOne, {
                categoryId: groceries.id,
                budgetSectionId: planB.id,
                month: '2026-11',
                amount: 200,
            }),
        ).rejects.toMatchObject({ statusCode: 409 } satisfies Partial<AppError>)

        await expect(
            createBudget(userOne, {
                categoryId: transit.id,
                budgetSectionId: otherUserPlan.id,
                month: '2026-11',
                amount: 25,
            }),
        ).rejects.toMatchObject({ statusCode: 404 } satisfies Partial<AppError>)
        await expect(
            createBudget(userOne, {
                categoryId: transit.id,
                budgetSectionId: emptyPlan.id,
                month: '2026-12',
                amount: 25,
            }),
        ).rejects.toMatchObject({ statusCode: 422 } satisfies Partial<AppError>)

        const deleted = await deleteBudgetSection(userOne, emptyPlan.id)
        expect(deleted).toMatchObject({ id: emptyPlan.id, name: 'Empty' })
    })

    it('serializes concurrent budget creation and empty-section deletion with database constraints', async () => {
        const duplicateSectionResults = await Promise.allSettled([
            createBudgetSection(userOne, { name: 'Concurrent name', month: '2026-11' }),
            createBudgetSection(userOne, { name: 'Concurrent name', month: '2026-11' }),
        ])
        expect(duplicateSectionResults.filter(({ status }) => status === 'fulfilled')).toHaveLength(
            1,
        )
        expect(
            duplicateSectionResults
                .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
                .map(({ reason }) => reason),
        ).toEqual([expect.objectContaining({ statusCode: 409 })])

        const categorySection = await createSection(userOne, {
            name: 'Concurrent categories',
            color: '#000000',
        })
        const category = await createCategory(userOne, {
            name: 'Shared category',
            icon: 'tag',
            sectionId: categorySection.id,
        })
        const planA = await createBudgetSection(userOne, {
            name: 'Concurrent A',
            month: '2026-11',
        })
        const planB = await createBudgetSection(userOne, {
            name: 'Concurrent B',
            month: '2026-11',
        })

        const createResults = await Promise.allSettled([
            createBudget(userOne, {
                categoryId: category.id,
                budgetSectionId: planA.id,
                month: '2026-11',
                amount: 50,
            }),
            createBudget(userOne, {
                categoryId: category.id,
                budgetSectionId: planB.id,
                month: '2026-11',
                amount: 75,
            }),
        ])
        expect(createResults.filter(({ status }) => status === 'fulfilled')).toHaveLength(1)
        expect(createResults.filter(({ status }) => status === 'rejected')).toHaveLength(1)
        expect(
            await prisma.budget.count({
                where: { userProfile: { authUserId: userOne.id }, categoryId: category.id },
            }),
        ).toBe(1)

        const removablePlan = await createBudgetSection(userOne, {
            name: 'Concurrent removal',
            month: '2026-12',
        })
        const [creation, deletion] = await Promise.allSettled([
            createBudget(userOne, {
                categoryId: category.id,
                budgetSectionId: removablePlan.id,
                month: '2026-12',
                amount: 20,
            }),
            deleteBudgetSection(userOne, removablePlan.id),
        ])
        expect(creation.status === 'fulfilled').not.toBe(deletion.status === 'fulfilled')

        const persistedBudgets = await prisma.budget.findMany({
            where: {
                userProfile: { authUserId: userOne.id },
                categoryId: category.id,
                month: '2026-12',
            },
            include: { userProfile: { select: { authUserId: true } } },
        })
        const persistedPlan = await prisma.budgetSection.findFirst({
            where: {
                id: removablePlan.id,
                userProfile: { authUserId: userOne.id },
                month: '2026-12',
            },
        })

        if (creation.status === 'fulfilled') {
            if (deletion.status !== 'rejected') {
                throw new Error('Budget creation and section deletion cannot both succeed.')
            }
            if (!(deletion.reason instanceof AppError)) {
                throw new Error('Budget section deletion failed with a non-application error.')
            }
            expect(deletion.reason).toMatchObject({
                code: 'CONFLICT',
                statusCode: 409,
                message: 'Budget section contains budgets and cannot be deleted',
            })
            expect(persistedBudgets).toHaveLength(1)
            expect(persistedBudgets[0]).toMatchObject({
                id: creation.value.id,
                userProfile: { authUserId: userOne.id },
                categoryId: category.id,
                budgetSectionId: removablePlan.id,
                month: '2026-12',
            })
            expect(persistedPlan).toMatchObject({
                id: removablePlan.id,
                userProfileId: persistedBudgets[0]?.userProfileId,
                month: '2026-12',
            })
        } else {
            if (deletion.status !== 'fulfilled') {
                throw new Error('When section deletion fails, budget creation must succeed.')
            }
            if (!(creation.reason instanceof AppError)) {
                throw new Error('Budget creation failed with a non-application error.')
            }
            expect([
                { code: 'NOT_FOUND', statusCode: 404, message: 'Budget section not found' },
                {
                    code: 'CONFLICT',
                    statusCode: 409,
                    message: 'A referenced budget resource is no longer available.',
                },
            ]).toContainEqual({
                code: creation.reason.code,
                statusCode: creation.reason.statusCode,
                message: creation.reason.message,
            })
            expect(persistedPlan).toBeNull()
            expect(persistedBudgets).toHaveLength(0)
        }
    })

    it('enforces budget-section ownership, month, and delete restrictions in PostgreSQL', async () => {
        const categorySection = await createSection(userOne, {
            name: 'Constraint categories',
            color: '#000000',
        })
        const category = await createCategory(userOne, {
            name: 'Constraint category',
            icon: 'tag',
            sectionId: categorySection.id,
        })
        const ownedPlan = await createBudgetSection(userOne, {
            name: 'Constraint plan',
            month: '2026-11',
        })
        const foreignPlan = await createBudgetSection(userTwo, {
            name: 'Foreign plan',
            month: '2026-11',
        })
        const otherMonthPlan = await createBudgetSection(userOne, {
            name: 'Other month plan',
            month: '2026-12',
        })
        const profile = await prisma.userProfile.findUniqueOrThrow({
            where: { authUserId: userOne.id },
        })

        await expect(
            prisma.budget.create({
                data: {
                    userProfileId: profile.id,
                    categoryId: category.id,
                    budgetSectionId: foreignPlan.id,
                    month: '2026-11',
                    amount: 10,
                },
            }),
        ).rejects.toMatchObject({ code: 'P2003' })
        await expect(
            prisma.budget.create({
                data: {
                    userProfileId: profile.id,
                    categoryId: category.id,
                    budgetSectionId: otherMonthPlan.id,
                    month: '2026-11',
                    amount: 10,
                },
            }),
        ).rejects.toMatchObject({ code: 'P2003' })

        const budget = await createBudget(userOne, {
            categoryId: category.id,
            budgetSectionId: ownedPlan.id,
            month: '2026-11',
            amount: 10,
        })
        await expect(prisma.budgetSection.delete({ where: { id: ownedPlan.id } })).rejects.toThrow(
            'Budget_budgetSectionId_userProfileId_month_fkey',
        )
        expect(await prisma.budget.findUnique({ where: { id: budget.id } })).not.toBeNull()
    })

    it('overwrites stored balances without changing transaction or budget totals', async () => {
        const section = await createSection(userOne, { name: 'Household', color: '#000000' })
        const category = await createCategory(userOne, {
            name: 'Groceries',
            icon: 'cart',
            sectionId: section.id,
        })
        const account = await createAccount(userOne, {
            name: 'Everyday account',
            currentBalance: 100,
            goal: 500,
            color: '#000000',
            icon: 'wallet',
        })
        const budgetSection = await createBudgetSection(userOne, {
            name: 'November plan',
            month: '2026-11',
        })
        await createBudget(userOne, {
            categoryId: category.id,
            budgetSectionId: budgetSection.id,
            month: '2026-11',
            amount: 50,
        })
        await createTransaction(userOne, {
            type: 'EXPENSE',
            amount: 20,
            date: '2026-11-02',
            accountId: account.id,
            categoryId: category.id,
            merchant: null,
            note: null,
        })

        const updated = await updateAccount(userOne, account.id, { currentBalance: -30.25 })
        expect(updated.currentBalance).toBe(-30.25)
        const metadataOnly = await updateAccount(userOne, account.id, { goal: 600 })
        expect(metadataOnly).toMatchObject({ currentBalance: -30.25, goal: 600 })

        expect(
            (await getMonthlySummary(userOne, { month: '2026-11', recentLimit: 5 })).totals,
        ).toMatchObject({ incomeTotal: 0, expenseTotal: 20, transactionCount: 1 })
        expect(await listBudgets(userOne, { month: '2026-11' })).toEqual([
            expect.objectContaining({ spent: 20, transactionCount: 1 }),
        ])
        expect(await prisma.transaction.count({ where: { accountId: account.id } })).toBe(1)
    })

    it('maintains balances across transaction creation, edits, transfers, and deletion', async () => {
        const checking = await createAccount(userOne, {
            name: 'Checking',
            currentBalance: 100,
            color: '#000000',
            icon: 'wallet',
        })
        const savings = await createAccount(userOne, {
            name: 'Savings',
            currentBalance: 20,
            color: '#ffffff',
            icon: 'wallet',
        })
        const other = await createAccount(userOne, {
            name: 'Other',
            currentBalance: -5,
            color: '#ffffff',
            icon: 'wallet',
        })

        const income = await createTransaction(userOne, {
            type: 'INCOME',
            amount: 10,
            date: '2026-11-01',
            accountId: checking.id,
            note: null,
        })
        const expense = await createTransaction(userOne, {
            type: 'EXPENSE',
            amount: 20,
            date: '2026-11-02',
            accountId: checking.id,
            categoryId: null,
            merchant: null,
            note: null,
        })
        await updateTransaction(userOne, expense.id, { amount: 25 })
        await updateTransaction(userOne, expense.id, { type: 'INCOME', amount: 5 })
        await updateTransaction(userOne, expense.id, { accountId: other.id })
        await updateTransaction(userOne, expense.id, { merchant: 'Metadata only' })

        expect((await getAccountById(userOne, checking.id)).currentBalance).toBe(110)
        expect((await getAccountById(userOne, other.id)).currentBalance).toBe(0)

        await deleteTransaction(userOne, expense.id)
        await expect(deleteTransaction(userOne, expense.id)).rejects.toMatchObject({
            statusCode: 404,
        } satisfies Partial<AppError>)
        expect((await getAccountById(userOne, other.id)).currentBalance).toBe(-5)

        const transfer = await createTransaction(userOne, {
            type: 'TRANSFER',
            amount: 15,
            date: '2026-11-03',
            fromAccountId: checking.id,
            toAccountId: savings.id,
            note: null,
        })
        await updateTransaction(userOne, transfer.id, { toAccountId: other.id })
        expect((await getAccountById(userOne, savings.id)).currentBalance).toBe(20)
        expect((await getAccountById(userOne, other.id)).currentBalance).toBe(10)

        await updateTransaction(userOne, transfer.id, { amount: 5 })
        expect((await getAccountById(userOne, checking.id)).currentBalance).toBe(105)
        expect((await getAccountById(userOne, other.id)).currentBalance).toBe(0)

        await deleteTransaction(userOne, transfer.id)
        expect((await getAccountById(userOne, checking.id)).currentBalance).toBe(110)
        expect((await getAccountById(userOne, other.id)).currentBalance).toBe(-5)
        expect(await prisma.transaction.findUnique({ where: { id: income.id } })).not.toBeNull()
    })

    it('applies financial transactions and manual balance edits to the default account', async () => {
        const profile = await getOrCreateUserProfile(userOne)
        const defaultAccount = await prisma.account.findFirstOrThrow({
            where: { userProfileId: profile.id, systemKey: 'DEFAULT' },
        })
        const ordinaryAccount = await createAccount(userOne, {
            name: 'Transfer destination',
            color: 'secondary',
            icon: 'wallet',
        })

        const income = await createTransaction(userOne, {
            type: 'INCOME',
            amount: 40,
            date: '2026-11-02',
            accountId: defaultAccount.id,
            categoryId: null,
        })
        const expense = await createTransaction(userOne, {
            type: 'EXPENSE',
            amount: 10,
            date: '2026-11-03',
            accountId: defaultAccount.id,
            categoryId: null,
        })
        const transfer = await createTransaction(userOne, {
            type: 'TRANSFER',
            amount: 8,
            date: '2026-11-04',
            fromAccountId: defaultAccount.id,
            toAccountId: ordinaryAccount.id,
        })
        expect((await getAccountById(userOne, defaultAccount.id)).currentBalance).toBe(22)
        expect((await getAccountById(userOne, ordinaryAccount.id)).currentBalance).toBe(8)

        await updateTransaction(userOne, transfer.id, { amount: 12 })
        expect((await getAccountById(userOne, defaultAccount.id)).currentBalance).toBe(18)
        expect((await getAccountById(userOne, ordinaryAccount.id)).currentBalance).toBe(12)

        const summaryBeforeManualEdit = await getMonthlySummary(userOne, { month: '2026-11' })
        expect(summaryBeforeManualEdit.totals).toMatchObject({
            incomeTotal: 40,
            expenseTotal: 10,
            transferTotal: 12,
            transactionCount: 3,
        })
        const manualUpdate = await updateAccount(userOne, defaultAccount.id, {
            currentBalance: 100.25,
            goal: 250,
        })
        expect(manualUpdate).toMatchObject({
            isSystem: true,
            currentBalance: 100.25,
            goal: 250,
        })
        expect((await getMonthlySummary(userOne, { month: '2026-11' })).totals).toEqual(
            summaryBeforeManualEdit.totals,
        )

        await deleteTransaction(userOne, transfer.id)
        expect((await getAccountById(userOne, defaultAccount.id)).currentBalance).toBe(112.25)
        expect((await getAccountById(userOne, ordinaryAccount.id)).currentBalance).toBe(0)
        await deleteTransaction(userOne, expense.id)
        expect((await getAccountById(userOne, defaultAccount.id)).currentBalance).toBe(122.25)
        await deleteTransaction(userOne, income.id)
        expect((await getAccountById(userOne, defaultAccount.id)).currentBalance).toBe(82.25)
        expect(await prisma.account.count({ where: { systemKey: 'DEFAULT' } })).toBe(1)
    })

    it('aggregates filtered monthly activity independently of pagination using current category metadata', async () => {
        const profile = await getOrCreateUserProfile(userOne)
        const defaultSection = await prisma.section.findFirstOrThrow({
            where: { userProfileId: profile.id, systemKey: 'OTHER' },
        })
        const defaultCategory = await prisma.category.findFirstOrThrow({
            where: { userProfileId: profile.id, systemKey: 'UNCATEGORIZED' },
        })
        await updateSection(userOne, defaultSection.id, { name: 'Default expenses', color: 'info' })
        await updateCategory(userOne, defaultCategory.id, {
            name: 'Everyday spending',
            icon: 'gift',
            sectionId: defaultSection.id,
        })

        const account = await createAccount(userOne, {
            name: 'Overview account',
            color: 'primary',
            icon: 'wallet',
        })
        const destination = await prisma.account.findFirstOrThrow({
            where: { userProfileId: profile.id, systemKey: 'DEFAULT' },
        })
        await createTransaction(userOne, {
            type: 'INCOME',
            amount: 10.01,
            date: '2026-12-01',
            accountId: account.id,
            merchant: 'Monthly income',
            note: null,
        })
        await createTransaction(userOne, {
            type: 'EXPENSE',
            amount: 3.01,
            date: '2026-12-01',
            accountId: account.id,
            categoryId: defaultCategory.id,
            merchant: 'Groceries',
            note: null,
        })
        await createTransaction(userOne, {
            type: 'TRANSFER',
            amount: 4,
            date: '2026-12-31',
            fromAccountId: account.id,
            toAccountId: destination.id,
            note: null,
        })
        await prisma.transaction.createMany({
            data: Array.from({ length: 101 }, (_, index) => ({
                userProfileId: profile.id,
                accountId: account.id,
                categoryId: defaultCategory.id,
                type: 'EXPENSE' as const,
                amount: 0.01,
                date: new Date('2026-12-15T00:00:00.000Z'),
                merchant: `Bulk receipt ${index}`,
            })),
        })

        const overview = await getTransactionOverview(userOne, { month: '2026-12' })
        expect(overview.totals).toEqual({
            incomeTotal: 10.01,
            expenseTotal: 4.02,
            transferTotal: 4,
            netTotal: 5.99,
            transactionCount: 104,
        })
        expect(overview.counts).toEqual({ income: 1, expense: 102, transfer: 1 })
        expect(overview.dailyCashFlow).toHaveLength(31)
        expect(overview.dailyCashFlow[0]).toMatchObject({
            date: '2026-12-01',
            incomeTotal: 10.01,
            expenseTotal: 3.01,
            netTotal: 7,
        })
        expect(overview.dailyCashFlow[14]).toMatchObject({
            date: '2026-12-15',
            expenseTotal: 1.01,
        })
        expect(overview.dailyCashFlow[30]).toMatchObject({
            date: '2026-12-31',
            transferTotal: 4,
            netTotal: 0,
        })
        const dailyTotals = overview.dailyCashFlow.reduce(
            (totals, day) => ({
                incomeTotal: Math.round((totals.incomeTotal + day.incomeTotal) * 100) / 100,
                expenseTotal: Math.round((totals.expenseTotal + day.expenseTotal) * 100) / 100,
                transferTotal: Math.round((totals.transferTotal + day.transferTotal) * 100) / 100,
            }),
            { incomeTotal: 0, expenseTotal: 0, transferTotal: 0 },
        )
        expect(dailyTotals).toEqual({
            incomeTotal: overview.totals.incomeTotal,
            expenseTotal: overview.totals.expenseTotal,
            transferTotal: overview.totals.transferTotal,
        })
        expect(overview.expenseBreakdown).toEqual([
            {
                categoryId: defaultCategory.id,
                name: 'Everyday spending',
                icon: 'gift',
                section: {
                    id: defaultSection.id,
                    name: 'Default expenses',
                    color: 'info',
                },
                total: 4.02,
                transactionCount: 102,
                percentage: 100,
            },
        ])
        expect(
            overview.expenseBreakdown.reduce((total, category) => total + category.total, 0),
        ).toBe(overview.totals.expenseTotal)

        const history = await listTransactions(userOne, {
            month: '2026-12',
            page: 1,
            pageSize: 100,
        })
        expect(history.items).toHaveLength(100)
        expect(history.meta.total).toBe(overview.totals.transactionCount)

        const filteredOverview = await getTransactionOverview(userOne, {
            month: '2026-12',
            type: 'EXPENSE',
            accountId: account.id,
            categoryId: defaultCategory.id,
            search: 'Bulk receipt 5',
        })
        const filteredHistory = await listTransactions(userOne, {
            month: '2026-12',
            type: 'EXPENSE',
            accountId: account.id,
            categoryId: defaultCategory.id,
            search: 'Bulk receipt 5',
            page: 1,
            pageSize: 100,
        })
        expect(filteredOverview.totals.transactionCount).toBe(filteredHistory.meta.total)
        expect(filteredOverview.totals.transactionCount).toBeGreaterThan(1)

        const accountIdTransferFilter = await getTransactionOverview(userOne, {
            month: '2026-12',
            type: 'TRANSFER',
            accountId: account.id,
        })
        expect(accountIdTransferFilter.totals.transactionCount).toBe(0)

        const totalsBeforeManualBalance = overview.totals
        await updateAccount(userOne, account.id, { currentBalance: 999.99 })
        expect((await getTransactionOverview(userOne, { month: '2026-12' })).totals).toEqual(
            totalsBeforeManualBalance,
        )
    })

    it('searches merchants and notes case-insensitively across history and overview', async () => {
        const profile = await getOrCreateUserProfile(userOne)
        const account = await createAccount(userOne, {
            name: 'Search account',
            color: 'primary',
            icon: 'wallet',
        })
        const category = await createCategory(userOne, {
            name: 'Search category',
            icon: 'food',
            sectionId: (
                await prisma.section.findFirstOrThrow({
                    where: { userProfileId: profile.id, systemKey: 'OTHER' },
                })
            ).id,
        })
        await createTransaction(userOne, {
            type: 'EXPENSE',
            amount: 25,
            date: '2026-12-10',
            accountId: account.id,
            categoryId: category.id,
            merchant: 'Groceries',
            note: null,
        })
        await createTransaction(userOne, {
            type: 'INCOME',
            amount: 100,
            date: '2026-12-10',
            accountId: account.id,
            merchant: null,
            note: 'Monthly Salary',
        })
        await createTransaction(userOne, {
            type: 'EXPENSE',
            amount: 50,
            date: '2026-11-30',
            accountId: account.id,
            categoryId: category.id,
            merchant: 'Groceries',
            note: null,
        })
        const foreignAccount = await createAccount(userTwo, {
            name: 'Foreign search account',
            color: 'secondary',
            icon: 'wallet',
        })
        await createTransaction(userTwo, {
            type: 'EXPENSE',
            amount: 75,
            date: '2026-12-10',
            accountId: foreignAccount.id,
            merchant: 'Groceries',
            note: null,
        })

        for (const search of ['groceries', 'GROCERIES', 'gRoCeRiEs']) {
            const [history, overview] = await Promise.all([
                listTransactions(userOne, {
                    month: '2026-12',
                    search,
                    page: 1,
                    pageSize: 100,
                }),
                getTransactionOverview(userOne, { month: '2026-12', search }),
            ])
            expect(history.meta.total).toBe(1)
            expect(overview.totals).toMatchObject({
                expenseTotal: 25,
                transactionCount: 1,
            })
            expect(overview.counts).toEqual({ income: 0, expense: 1, transfer: 0 })
            expect(overview.expenseBreakdown[0]).toMatchObject({
                total: 25,
                transactionCount: 1,
            })
        }

        const noteHistory = await listTransactions(userOne, {
            search: 'salary',
            page: 1,
            pageSize: 100,
        })
        const noteOverview = await getTransactionOverview(userOne, {
            month: '2026-12',
            search: 'SALARY',
        })
        expect(noteHistory.meta.total).toBe(1)
        expect(noteOverview.totals).toMatchObject({
            incomeTotal: 100,
            transactionCount: 1,
        })

        const combinedHistory = await listTransactions(userOne, {
            month: '2026-12',
            type: 'EXPENSE',
            accountId: account.id,
            categoryId: category.id,
            search: 'groc',
            page: 1,
            pageSize: 100,
        })
        const combinedOverview = await getTransactionOverview(userOne, {
            month: '2026-12',
            type: 'EXPENSE',
            accountId: account.id,
            categoryId: category.id,
            search: 'groc',
        })
        expect(combinedHistory.meta.total).toBe(1)
        expect(combinedOverview.totals.transactionCount).toBe(combinedHistory.meta.total)

        const nonMatch = await listTransactions(userOne, {
            search: 'grocery',
            page: 1,
            pageSize: 100,
        })
        expect(nonMatch.meta.total).toBe(0)
    })

    it('reflects transaction creation, edits, and deletion without crossing user boundaries', async () => {
        const account = await createAccount(userOne, {
            name: 'Lifecycle account',
            color: 'primary',
            icon: 'wallet',
        })
        const transaction = await createTransaction(userOne, {
            type: 'EXPENSE',
            amount: 12.34,
            date: '2026-12-01',
            accountId: account.id,
            categoryId: null,
            note: 'before edit',
        })
        expect(
            (await getTransactionOverview(userOne, { month: '2026-12' })).totals.expenseTotal,
        ).toBe(12.34)

        await updateTransaction(userOne, transaction.id, {
            amount: 9.99,
            date: '2026-12-31',
        })
        const afterEdit = await getTransactionOverview(userOne, { month: '2026-12' })
        expect(afterEdit.totals).toMatchObject({ expenseTotal: 9.99, transactionCount: 1 })
        expect(afterEdit.dailyCashFlow[30]?.expenseTotal).toBe(9.99)

        const foreignAccount = await createAccount(userTwo, {
            name: 'Foreign lifecycle account',
            color: 'secondary',
            icon: 'wallet',
        })
        await createTransaction(userTwo, {
            type: 'EXPENSE',
            amount: 100,
            date: '2026-12-31',
            accountId: foreignAccount.id,
            categoryId: null,
            note: null,
        })
        expect((await getTransactionOverview(userOne, { month: '2026-12' })).totals).toEqual(
            afterEdit.totals,
        )

        await deleteTransaction(userOne, transaction.id)
        expect((await getTransactionOverview(userOne, { month: '2026-12' })).totals).toMatchObject({
            expenseTotal: 0,
            transactionCount: 0,
        })
        expect(
            (await getTransactionOverview(userTwo, { month: '2026-12' })).totals.expenseTotal,
        ).toBe(100)
    })

    it('rolls back a transaction when its account balance exceeds Decimal(12,2)', async () => {
        const account = await createAccount(userOne, {
            name: 'Maximum balance',
            currentBalance: 9_999_999_999.99,
            color: '#000000',
            icon: 'wallet',
        })

        await expect(
            createTransaction(userOne, {
                type: 'INCOME',
                amount: 0.01,
                date: '2026-11-04',
                accountId: account.id,
                note: null,
            }),
        ).rejects.toThrow()

        expect(await prisma.transaction.count({ where: { accountId: account.id } })).toBe(0)
        expect((await getAccountById(userOne, account.id)).currentBalance).toBe(9_999_999_999.99)
    })

    it('serializes concurrent transactions and manual balance overwrites', async () => {
        const account = await createAccount(userOne, {
            name: 'Concurrent account',
            currentBalance: 100,
            color: '#000000',
            icon: 'wallet',
        })

        await Promise.all(
            Array.from({ length: 10 }, (_, index) =>
                createTransaction(userOne, {
                    type: index % 2 === 0 ? 'INCOME' : 'EXPENSE',
                    amount: 0.1,
                    date: `2026-11-${String(index + 1).padStart(2, '0')}`,
                    accountId: account.id,
                    ...(index % 2 === 0 ? {} : { categoryId: null, merchant: null }),
                    note: null,
                }),
            ),
        )
        expect((await getAccountById(userOne, account.id)).currentBalance).toBe(100)

        await Promise.all([
            updateAccount(userOne, account.id, { currentBalance: 50 }),
            createTransaction(userOne, {
                type: 'INCOME',
                amount: 10,
                date: '2026-11-11',
                accountId: account.id,
                note: null,
            }),
        ])
        expect([50, 60]).toContain((await getAccountById(userOne, account.id)).currentBalance)
    })
})
