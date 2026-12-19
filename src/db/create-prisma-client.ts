import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../generated/prisma/client.js'

export const createPrismaClient = (databaseUrl: string) => {
    const connectionUrl = new URL(databaseUrl)
    const schema = connectionUrl.searchParams.get('schema') ?? 'public'
    const options = connectionUrl.searchParams.get('options')
    const quotedSchema = `"${schema.replaceAll('"', '""')}"`
    connectionUrl.searchParams.set(
        'options',
        `${options ? `${options} ` : ''}-c search_path=${quotedSchema}`,
    )
    connectionUrl.searchParams.delete('schema')

    const adapter = new PrismaPg(
        {
            connectionString: connectionUrl.toString(),
            connectionTimeoutMillis: 5_000,
            idleTimeoutMillis: 300_000,
        },
        { schema },
    )

    return new PrismaClient({ adapter })
}
