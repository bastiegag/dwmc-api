import { z } from 'zod'
import { monetaryNumberSchema } from '../../shared/money/schema.js'

export const createAccountBalanceAdjustmentSchema = z.object({
    actualBalance: monetaryNumberSchema,
    note: z.string().trim().max(500).nullable().optional(),
})

export const getAccountBalanceAdjustmentsQuerySchema = z.object({
    page: z.coerce.number().int().positive().default(1),
    pageSize: z.coerce.number().int().positive().max(100).default(25),
})

export type CreateAccountBalanceAdjustmentInput = z.infer<
    typeof createAccountBalanceAdjustmentSchema
>
export type GetAccountBalanceAdjustmentsQueryInput = z.infer<
    typeof getAccountBalanceAdjustmentsQuerySchema
>
