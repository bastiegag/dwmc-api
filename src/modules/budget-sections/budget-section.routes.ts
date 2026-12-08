import { Hono } from 'hono'
import type { AppBindings } from '../../types/app.js'
import { successResponse, paginatedResponse } from '../../shared/http/api-response.js'
import { parseOrThrow, validateBody } from '../../shared/validation/validate.js'
import { authMiddleware } from '../auth/auth.middleware.js'
import {
    budgetSectionParamsSchema,
    createBudgetSectionSchema,
    getBudgetSectionsQuerySchema,
    updateBudgetSectionSchema,
} from './budget-section.schema.js'
import {
    createBudgetSection,
    deleteBudgetSection,
    listBudgetSections,
    updateBudgetSection,
} from './budget-section.service.js'

const budgetSectionRoutes = new Hono<AppBindings>()

budgetSectionRoutes.get('/', authMiddleware, async (c) => {
    const query = parseOrThrow(getBudgetSectionsQuerySchema, c.req.query())
    const result = await listBudgetSections(c.get('authUser'), query)
    return c.json(paginatedResponse(result.items, result.nextCursor))
})

budgetSectionRoutes.post('/', authMiddleware, async (c) => {
    const input = await validateBody(c, createBudgetSectionSchema)
    const section = await createBudgetSection(c.get('authUser'), input)
    return c.json(successResponse(section), 201)
})

budgetSectionRoutes.patch('/:id', authMiddleware, async (c) => {
    const params = parseOrThrow(budgetSectionParamsSchema, c.req.param())
    const input = await validateBody(c, updateBudgetSectionSchema)
    const section = await updateBudgetSection(c.get('authUser'), params.id, input)
    return c.json(successResponse(section))
})

budgetSectionRoutes.delete('/:id', authMiddleware, async (c) => {
    const params = parseOrThrow(budgetSectionParamsSchema, c.req.param())
    const section = await deleteBudgetSection(c.get('authUser'), params.id)
    return c.json(successResponse(section))
})

export { budgetSectionRoutes }
