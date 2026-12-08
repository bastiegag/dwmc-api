import type { AuthUser } from '../../types/app.js'
import { upsertProfileWithDefaults } from '../profile/profile.repository.js'

/**
 * Returns the UserProfile for the given Supabase user, creating or updating it
 * if necessary.
 *
 * This is the canonical way to sync a Supabase Auth user with the local database.
 * All future business data (transactions, budgets, etc.) will be scoped to the
 * UserProfile via its `id` field.
 */
export const getOrCreateUserProfile = async (authUser: AuthUser) => {
    return upsertProfileWithDefaults(authUser.id, authUser.email ?? null)
}
