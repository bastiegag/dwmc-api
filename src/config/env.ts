import 'dotenv/config'
import { z } from 'zod'

const envSchema = z.object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    APP_ORIGIN: z.string().url(),
    DATABASE_URL: z.string().min(1),
    SUPABASE_URL: z.string().url(),
    SUPABASE_ANON_KEY: z.string().min(1),
    RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().positive().default(60),
    RATE_LIMIT_MAX_KEYS: z.coerce.number().int().positive().default(10_000),
    RATE_LIMIT_AUTH_PER_MINUTE: z.coerce.number().int().positive().default(10),
    RATE_LIMIT_EXPENSIVE_PER_MINUTE: z.coerce.number().int().positive().default(30),
    RATE_LIMIT_MUTATION_PER_MINUTE: z.coerce.number().int().positive().default(60),
    RATE_LIMIT_READ_PER_MINUTE: z.coerce.number().int().positive().default(120),
    RATE_LIMIT_ANONYMOUS_PER_MINUTE: z.coerce.number().int().positive().default(300),
})

const parsed = envSchema.safeParse(process.env)

if (!parsed.success) {
    // Fail fast at startup — a misconfigured app should never silently continue.
    console.error('❌ Invalid environment variables:', parsed.error.flatten().fieldErrors)
    process.exit(1)
}

export const env = parsed.data
