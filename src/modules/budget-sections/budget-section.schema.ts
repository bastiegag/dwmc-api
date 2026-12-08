import { z } from 'zod'
import { paginationSchema } from '../../shared/validation/pagination.js'

const monthSchema = z
    .string()
    .regex(/^\d{4}-\d{2}$/, 'Month must use YYYY-MM format')
    .refine((value) => {
        const month = Number(value.slice(5))
        return month >= 1 && month <= 12
    }, 'Month must be a valid calendar month')

export const createBudgetSectionSchema = z.object({
    name: z.string().trim().min(1).max(80),
    month: monthSchema,
})

export const updateBudgetSectionSchema = z
    .object({
        name: z.string().trim().min(1).max(80).optional(),
    })
    .refine((value) => value.name !== undefined, 'At least one field must be provided')

export const budgetSectionParamsSchema = z.object({
    id: z.string().min(1),
})

export const getBudgetSectionsQuerySchema = z
    .object({
        month: monthSchema,
    })
    .merge(paginationSchema)

export type CreateBudgetSectionInput = z.infer<typeof createBudgetSectionSchema>
export type UpdateBudgetSectionInput = z.infer<typeof updateBudgetSectionSchema>
export type BudgetSectionParamsInput = z.infer<typeof budgetSectionParamsSchema>
export type GetBudgetSectionsQueryInput = z.infer<typeof getBudgetSectionsQuerySchema>
