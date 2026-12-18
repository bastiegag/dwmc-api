import { Hono } from 'hono'
import type { AppBindings } from '../../types/app.js'
import { authMiddleware } from '../auth/auth.middleware.js'
import { paginatedMetaResponse, successResponse } from '../../shared/http/api-response.js'
import { parseOrThrow, validateBody } from '../../shared/validation/validate.js'
import {
    createTransactionSchema,
    getTransactionsQuerySchema,
    getTransactionOverviewQuerySchema,
    transactionParamsSchema,
    updateTransactionSchema,
} from './transaction.schema.js'
import {
    createTransaction,
    getTransactionById,
    getTransactionOverview,
    listTransactions,
    updateTransaction,
    deleteTransaction,
} from './transaction.service.js'

const transactionRoutes = new Hono<AppBindings>()

transactionRoutes.get('/', authMiddleware, async (c) => {
    const authUser = c.get('authUser')
    const query = parseOrThrow(getTransactionsQuerySchema, c.req.query())
    const result = await listTransactions(authUser, query)

    return c.json(paginatedMetaResponse(result.items, result.meta))
})

transactionRoutes.post('/', authMiddleware, async (c) => {
    const authUser = c.get('authUser')
    const input = await validateBody(c, createTransactionSchema)
    const tx = await createTransaction(authUser, input)
    return c.json(successResponse(tx), 201)
})

transactionRoutes.get('/overview', authMiddleware, async (c) => {
    const authUser = c.get('authUser')
    const query = parseOrThrow(getTransactionOverviewQuerySchema, c.req.query())
    const overview = await getTransactionOverview(authUser, query)
    return c.json(successResponse(overview))
})

transactionRoutes.get('/:id', authMiddleware, async (c) => {
    const authUser = c.get('authUser')
    const params = parseOrThrow(transactionParamsSchema, c.req.param())
    const tx = await getTransactionById(authUser, params.id)
    return c.json(successResponse(tx))
})

transactionRoutes.patch('/:id', authMiddleware, async (c) => {
    const authUser = c.get('authUser')
    const params = parseOrThrow(transactionParamsSchema, c.req.param())
    const input = await validateBody(c, updateTransactionSchema)
    const tx = await updateTransaction(authUser, params.id, input)
    return c.json(successResponse(tx))
})

transactionRoutes.delete('/:id', authMiddleware, async (c) => {
    const authUser = c.get('authUser')
    const params = parseOrThrow(transactionParamsSchema, c.req.param())
    const tx = await deleteTransaction(authUser, params.id)
    return c.json(successResponse(tx))
})

export { transactionRoutes }
