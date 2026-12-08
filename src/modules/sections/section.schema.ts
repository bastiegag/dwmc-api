import { z } from 'zod'
import { paginationSchema } from '../../shared/validation/pagination.js'

export const createSectionSchema = z
    .object({
        name: z.string().trim().min(1).max(80),
        color: z.string().trim().min(1).max(40),
    })
    .strict()

export const updateSectionSchema = z
    .object({
        name: z.string().trim().min(1).max(80).optional(),
        color: z.string().trim().min(1).max(40).optional(),
    })
    .strict()

export const sectionParamsSchema = z.object({
    id: z.string().min(1),
})

export const getSectionsQuerySchema = z
    .object({
        includeCategories: z
            .enum(['true', 'false'])
            .optional()
            .transform((value) => value === 'true'),
    })
    .merge(paginationSchema)
    .strict()

export type CreateSectionInput = z.infer<typeof createSectionSchema>
export type UpdateSectionInput = z.infer<typeof updateSectionSchema>
export type SectionParamsInput = z.infer<typeof sectionParamsSchema>
export type GetSectionsQueryInput = z.infer<typeof getSectionsQuerySchema>
