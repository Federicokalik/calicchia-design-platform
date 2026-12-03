import { Context, Next } from 'hono';
import { jwtVerify } from 'jose';
import { getJwtSecret } from '../lib/jwt';
import { adminMessage } from '../lib/admin-locale';
import { getAdminSession, type AdminAuthSession } from '../lib/auth/better-auth';
import { logger } from '../lib/logger';

const log = logger.child({ scope: 'auth-middleware' });

/** Un JWT interno vale al massimo 12 ore dall'autenticazione d'origine. */
const INTERNAL_JWT_MAX_AGE_MS = 12 * 60 * 60 * 1000;

/** Utente admin autenticato, come lo leggono le rotte (`c.get('user')`). */
export interface AuthUser {
  id: string;
  email: string;
  role: string;
}

/**
 * Token Bearer dell'header Authorization: solo per le chiamate interne
 * (gateway MCP in-process, test, script). Il browser usa il cookie di sessione
 * di Better Auth; il cookie auth_token dell'accesso precedente non vale più.
 */
export function extractBearerToken(c: Context): string | null {
  const header = c.req.header('Authorization');
  if (header?.startsWith('Bearer ')) return header.slice('Bearer '.length).trim() || null;
  return null;
}

/**
 * Admin autenticato dalla richiesta, senza rispondere:
 *  1. sessione Better Auth dal cookie (scorrevole, 90 giorni);
 *  2. JWT interno firmato con JWT_SECRET, con role 'admin'.
 * `setCookies` sono i Set-Cookie da inoltrare quando la sessione si è
 * rinnovata. `status` distingue "non autenticato" (401) da "non admin" (403).
 */
export async function resolveAdmin(c: Context): Promise<
  | { ok: true; user: AuthUser; session: AdminAuthSession['session'] | null; setCookies: string[] }
  | { ok: false; status: 401 | 403 }
> {
  try {
    const { data, headers } = await getAdminSession(c.req.raw.headers);
    const setCookies = headers?.getSetCookie?.() ?? [];
    if (data) {
      if (data.user.role !== 'admin') return { ok: false, status: 403 };
      return {
        ok: true,
        user: { id: data.user.id, email: data.user.email, role: 'admin' },
        session: data.session,
        setCookies,
      };
    }
  } catch (err) {
    // Database o configurazione: la richiesta non è autenticata, ma va visto nel log.
    log.error({ err }, 'lettura della sessione non riuscita');
  }

  const token = extractBearerToken(c);
  if (!token) return { ok: false, status: 401 };
  try {
    const { payload } = await jwtVerify(token, getJwtSecret());
    if (!payload.sub || !payload.role) return { ok: false, status: 401 };
    if (payload.role !== 'admin') return { ok: false, status: 403 };
    // Durata massima dall'autenticazione d'origine (auth_at), anche per un
    // token firmato di recente: niente JWT "eterni" (SEC-05).
    const authAt = typeof payload.auth_at === 'number' ? payload.auth_at : null;
    if (authAt !== null && Date.now() - authAt > INTERNAL_JWT_MAX_AGE_MS) return { ok: false, status: 401 };
    return {
      ok: true,
      user: { id: String(payload.sub), email: String(payload.email ?? ''), role: 'admin' },
      session: null,
      setCookies: [],
    };
  } catch {
    return { ok: false, status: 401 };
  }
}

export async function authMiddleware(c: Context, next: Next) {
  const resolved = await resolveAdmin(c);
  if (!resolved.ok) {
    return resolved.status === 403
      ? c.json({ error: adminMessage(c, 'adminOnly') }, 403)
      : c.json({ error: adminMessage(c, 'authRequired') }, 401);
  }
  c.set('user', resolved.user);
  if (resolved.session) c.set('authSession', resolved.session);
  // Prima di next(): le intestazioni impostate ora finiscono nella risposta.
  for (const cookie of resolved.setCookies) c.header('Set-Cookie', cookie, { append: true });
  await next();
}
