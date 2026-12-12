import 'dotenv/config'
import type { PrismaClient } from '../generated/prisma/client.js'
import { createPrismaClient } from './create-prisma-client.js'

// Reuse the PrismaClient instance in development to avoid exhausting connection limits
// when the module is hot-reloaded by tsx watch.
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient }
const databaseUrl = process.env['DATABASE_URL']

if (!databaseUrl) {
    throw new Error('DATABASE_URL must be set before initializing Prisma Client.')
}

export const prisma = globalForPrisma.prisma ?? createPrismaClient(databaseUrl)

if (process.env['NODE_ENV'] !== 'production') {
    globalForPrisma.prisma = prisma
}
