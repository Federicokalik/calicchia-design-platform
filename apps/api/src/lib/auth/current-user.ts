import type { Context } from 'hono';
import type { AuthUser } from '../../middleware/auth';

/**
 * Id dell'admin autenticato da authMiddleware, o null. Le rotte dietro
 * authMiddleware lo leggono da qui invece di riverificare il token.
 */
export function currentUserId(c: Context): string | null {
  const user = c.get('user') as AuthUser | undefined;
  return user?.id ?? null;
}
