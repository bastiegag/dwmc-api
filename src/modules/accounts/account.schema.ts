import { z } from 'zod'
import { monetaryNumberSchema } from '../../shared/money/schema.js'

const queryBooleanSchema = z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true')

export const createAccountSchema = z.object({
    name: z.string().trim().min(1).max(80),
    currentBalance: monetaryNumberSchema.optional(),
    goal: monetaryNumberSchema
        .refine((value) => value > 0, 'Number must be greater than 0')
        .nullable()
        .optional(),
    color: z.string().trim().min(1).max(40),
    icon: z.string().trim().min(1).max(80),
})

export const updateAccountSchema = z.object({
    name: z.string().trim().min(1).max(80).optional(),
    currentBalance: monetaryNumberSchema.optional(),
    goal: monetaryNumberSchema
        .refine((value) => value > 0, 'Number must be greater than 0')
        .nullable()
        .optional(),
    color: z.string().trim().min(1).max(40).optional(),
    icon: z.string().trim().min(1).max(80).optional(),
})

export const accountParamsSchema = z.object({
    id: z.string().min(1),
})

export const getAccountsQuerySchema = z.object({
    includeArchived: queryBooleanSchema,
})

export type CreateAccountInput = z.infer<typeof createAccountSchema>
export type UpdateAccountInput = z.infer<typeof updateAccountSchema>
export type AccountParamsInput = z.infer<typeof accountParamsSchema>
export type GetAccountsQueryInput = z.infer<typeof getAccountsQuerySchema>
