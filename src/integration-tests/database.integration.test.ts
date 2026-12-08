import { beforeAll, beforeEach, afterAll, describe, expect, it } from 'vitest'
import { prisma } from '../db/prisma.js'
import type { AppError } from '../shared/errors/AppError.js'
import { getMonthlySummary } from '../modules/summary/summary.service.js'
import { createAccount, getAccountById } from '../modules/accounts/account.service.js'
import { archiveAccount } from '../modules/accounts/account.service.js'
import {
    getAccountBalanceAdjustmentHistory,
    reconcileAccountBalance,
} from '../modules/accounts/account-balance-adjustment.service.js'
import { createBudget, listBudgets, updateBudget } from '../modules/budgets/budget.service.js'
import {
    createBudgetSection,
    deleteBudgetSection,
    listBudgetSections,
    updateBudgetSection,
} from '../modules/budget-sections/budget-section.service.js'
import { createCategory } from '../modules/categories/category.service.js'
import { createSection } from '../modules/sections/section.service.js'
import {
    archiveTransaction,
    createTransaction,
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
    await prisma.$executeRaw`TRUNCATE TABLE "AccountBalanceAdjustment"`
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

        expect(profileOne?.accounts.map(({ id }) => id)).toEqual([accountOne.id])
        expect(profileTwo?.accounts.map(({ id }) => id)).toEqual([accountTwo.id])
        expect(
            await prisma.account.findFirst({
                where: { id: accountTwo.id, userProfileId: profileOne?.id },
            }),
        ).toBeNull()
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

    it('preserves cents, balances, archive behavior, and month boundaries', async () => {
        const account = await createAccount(userOne, {
            name: 'Checking',
            startingBalance: 100.1,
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
        const archived = await createTransaction(userOne, {
            type: 'EXPENSE',
            amount: 50,
            date: '2026-11-15',
            accountId: account.id,
            categoryId: null,
            merchant: null,
            note: null,
        })
        await archiveTransaction(userOne, archived.id)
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
        expect(stored.map((transaction) => transaction.amount.toString())).toEqual([
            '0.2',
            '50',
            '25',
        ])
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

        const budgets = await listBudgets(userOne, { month: '2026-11', includeArchived: false })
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
        if (creation.status === 'rejected') {
            expect(creation.reason).toMatchObject({ statusCode: 409 })
        }
        if (deletion.status === 'rejected') {
            expect(deletion.reason).toMatchObject({ statusCode: 409 })
        }
        const persistedBudget = await prisma.budget.findFirst({
            where: {
                userProfile: { authUserId: userOne.id },
                categoryId: category.id,
                month: '2026-12',
            },
        })
        const persistedPlan = await prisma.budgetSection.findUnique({
            where: { id: removablePlan.id },
        })
        expect(creation.status === 'fulfilled' && deletion.status === 'fulfilled').toBe(false)
        expect(persistedBudget === null || persistedPlan !== null).toBe(true)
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

    it('reconciles consecutive signed cent-precise differences without changing the baseline', async () => {
        const account = await createAccount(userOne, {
            name: 'Reconciled checking',
            startingBalance: 100.1,
            color: '#000000',
            icon: 'wallet',
        })

        const first = await reconcileAccountBalance(userOne, account.id, {
            actualBalance: 110.25,
            note: 'First statement',
        })
        const second = await reconcileAccountBalance(userOne, account.id, {
            actualBalance: 90.05,
        })

        expect(first).toMatchObject({
            adjustment: {
                amount: 10.15,
                previousBalance: 100.1,
                resultingBalance: 110.25,
            },
            currentBalance: 110.25,
            noOp: false,
        })
        expect(second).toMatchObject({
            adjustment: {
                amount: -20.2,
                previousBalance: 110.25,
                resultingBalance: 90.05,
            },
            currentBalance: 90.05,
            noOp: false,
        })
        expect(
            Number(
                (await prisma.account.findUnique({ where: { id: account.id } }))?.startingBalance,
            ),
        ).toBe(100.1)
        expect(await prisma.transaction.count({ where: { accountId: account.id } })).toBe(0)

        const history = await getAccountBalanceAdjustmentHistory(userOne, account.id, {
            page: 1,
            pageSize: 10,
        })
        expect(history.items.map(({ resultingBalance }) => resultingBalance)).toEqual([
            90.05, 110.25,
        ])
        expect(history.meta.total).toBe(2)
    })

    it('includes reconciliation in account balances but not transaction or budget reports', async () => {
        const section = await createSection(userOne, { name: 'Reconciliation', color: '#000000' })
        const category = await createCategory(userOne, {
            name: 'Household',
            icon: 'home',
            sectionId: section.id,
        })
        const account = await createAccount(userOne, {
            name: 'Savings',
            type: 'SAVINGS',
            goal: 500,
            startingBalance: 100,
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
        await reconcileAccountBalance(userOne, account.id, { actualBalance: 150 })

        expect((await getAccountById(userOne, account.id)).currentBalance).toBe(150)
        expect(
            (await getMonthlySummary(userOne, { month: '2026-11', recentLimit: 5 })).totals,
        ).toMatchObject({ incomeTotal: 0, expenseTotal: 0, transactionCount: 0 })
        expect(await prisma.transaction.count()).toBe(0)
        expect(await listBudgets(userOne, { month: '2026-11', includeArchived: false })).toEqual([
            expect.objectContaining({ spent: 0, transactionCount: 0 }),
        ])
    })

    it('keeps reconciled balances correct across later transactions and transfers', async () => {
        const checking = await createAccount(userOne, {
            name: 'Checking',
            startingBalance: 100,
            color: '#000000',
            icon: 'wallet',
        })
        const savings = await createAccount(userOne, {
            name: 'Savings',
            startingBalance: 10,
            color: '#ffffff',
            icon: 'wallet',
        })
        await reconcileAccountBalance(userOne, checking.id, { actualBalance: 80 })
        await createTransaction(userOne, {
            type: 'INCOME',
            amount: 5,
            date: '2026-11-01',
            accountId: checking.id,
            note: null,
        })
        await createTransaction(userOne, {
            type: 'EXPENSE',
            amount: 3,
            date: '2026-11-02',
            accountId: checking.id,
            categoryId: null,
            merchant: null,
            note: null,
        })
        await createTransaction(userOne, {
            type: 'TRANSFER',
            amount: 7,
            date: '2026-11-03',
            fromAccountId: checking.id,
            toAccountId: savings.id,
            note: null,
        })

        expect((await getAccountById(userOne, checking.id)).currentBalance).toBe(75)
        expect((await getAccountById(userOne, savings.id)).currentBalance).toBe(17)
    })

    it('rejects archived and unowned accounts and returns no-op for a negative actual balance', async () => {
        const owned = await createAccount(userOne, {
            name: 'Credit card',
            type: 'CREDIT_CARD',
            color: '#000000',
            icon: 'credit-card',
        })
        expect(
            await reconcileAccountBalance(userOne, owned.id, { actualBalance: -25.35 }),
        ).toMatchObject({ currentBalance: -25.35, noOp: false })
        expect(
            await reconcileAccountBalance(userOne, owned.id, { actualBalance: -25.35 }),
        ).toMatchObject({ adjustment: null, currentBalance: -25.35, noOp: true })

        const foreign = await createAccount(userTwo, {
            name: 'Private',
            color: '#ffffff',
            icon: 'wallet',
        })
        await expect(
            reconcileAccountBalance(userOne, foreign.id, { actualBalance: 10 }),
        ).rejects.toMatchObject({ statusCode: 404 } satisfies Partial<AppError>)

        await archiveAccount(userOne, owned.id)
        await expect(
            reconcileAccountBalance(userOne, owned.id, { actualBalance: 10 }),
        ).rejects.toMatchObject({ statusCode: 422 } satisfies Partial<AppError>)
    })

    it('serializes concurrent corrections and transaction writes on account rows', async () => {
        const account = await createAccount(userOne, {
            name: 'Concurrent account',
            startingBalance: 100,
            color: '#000000',
            icon: 'wallet',
        })
        const concurrentCorrections = await Promise.all([
            reconcileAccountBalance(userOne, account.id, { actualBalance: 80 }),
            reconcileAccountBalance(userOne, account.id, { actualBalance: 80 }),
        ])
        expect(concurrentCorrections.filter(({ noOp }) => noOp)).toHaveLength(1)
        expect(
            await prisma.accountBalanceAdjustment.count({ where: { accountId: account.id } }),
        ).toBe(1)

        const [reconciliation] = await Promise.all([
            reconcileAccountBalance(userOne, account.id, { actualBalance: 50 }),
            createTransaction(userOne, {
                type: 'EXPENSE',
                amount: 10,
                date: '2026-11-04',
                accountId: account.id,
                categoryId: null,
                merchant: null,
                note: null,
            }),
        ])
        const finalBalance = (await getAccountById(userOne, account.id)).currentBalance
        expect(finalBalance).toBe(reconciliation.adjustment?.previousBalance === 80 ? 40 : 50)
    })

    it('rejects updates and deletes to persisted adjustment records', async () => {
        const account = await createAccount(userOne, {
            name: 'Immutable history',
            color: '#000000',
            icon: 'wallet',
        })
        const { adjustment } = await reconcileAccountBalance(userOne, account.id, {
            actualBalance: 20,
        })
        if (!adjustment) throw new Error('Expected reconciliation adjustment')

        await expect(
            prisma.accountBalanceAdjustment.update({
                where: { id: adjustment.id },
                data: { note: 'edited' },
            }),
        ).rejects.toThrow(/immutable/)
        await expect(
            prisma.accountBalanceAdjustment.delete({ where: { id: adjustment.id } }),
        ).rejects.toThrow(/immutable/)
    })
})
