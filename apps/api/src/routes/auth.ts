import { Hono, type Context } from 'hono';
import bcrypt from 'bcrypt';
import { sql } from '../db';
import { authMiddleware } from '../middleware/auth';
import { createRateLimit } from '../middleware/rate-limit';
import { adminMessage, isAdminLocale } from '../lib/admin-locale';
import { clearAuthCookie, clearAdminRefreshCookie } from '../lib/cookies';
import { signOutAdmin } from '../lib/auth/better-auth';
import { currentUserId } from '../lib/auth/current-user';
import { ADMIN_REFRESH_COOKIE_NAME, revokeAdminSession } from '../lib/admin-sessions';

/**
 * Rotte dell'admin attorno all'accesso: profilo, lingua, primo setup, logout.
 * Il login (passkey, password + TOTP), le sessioni e la sicurezza li gestisce
 * Better Auth su /api/identity (lib/auth/better-auth.ts).
 */
export const auth = new Hono();

const setupRateLimit = createRateLimit(5, 15 * 60 * 1000);

/** Rotte dell'accesso precedente: chi le chiama ha l'admin vecchio in cache. */
const MOVED = { error: 'Accesso aggiornato: ricarica la pagina.' };
for (const path of ['/login', '/refresh', '/keep-alive', '/mfa/setup', '/mfa/enable', '/mfa/disable']) {
  auth.post(path, (c) => c.json(MOVED, 410));
}

// GET /api/auth/me — uses shared authMiddleware so future cookie/refresh logic
// (e.g., last-activity bump) automatically applies here too.
auth.get('/me', authMiddleware, async (c) => {
  const u = (c as any).get('user') as { id?: string } | undefined;
  const userId = u?.id;
  if (!userId) return c.json({ error: adminMessage(c, 'authRequired') }, 401);

  const rows = await sql`
    SELECT u.id, u.email, u.role, u.mfa_enabled, p.full_name, p.avatar_url, p.ui_locale,
           (SELECT COUNT(*)::int FROM auth_passkeys k WHERE k.user_id = u.id) AS passkey_count
    FROM users u
    LEFT JOIN profiles p ON p.id = u.id
    WHERE u.id = ${userId}
    LIMIT 1
  `;

  const user = rows[0];
  if (!user) return c.json({ error: adminMessage(c, 'userNotFound') }, 404);
  user.ui_locale = user.ui_locale || 'it';
  return c.json({ user });
});

// PATCH /api/auth/me/locale — persist logged-in admin UI language.
auth.patch('/me/locale', authMiddleware, async (c) => {
  const u = (c as any).get('user') as { id?: string } | undefined;
  const userId = u?.id;
  if (!userId) return c.json({ error: adminMessage(c, 'authRequired') }, 401);

  const { locale } = await c.req.json<{ locale?: string }>();
  if (!isAdminLocale(locale)) {
    return c.json({ error: adminMessage(c, 'unsupportedLocale') }, 400);
  }

  const [profile] = await sql`
    UPDATE profiles
    SET ui_locale = ${locale}, updated_at = NOW()
    WHERE id = ${userId}
    RETURNING ui_locale
  `;

  return c.json({ locale: profile?.ui_locale || locale });
});

// ─── Dispositivi e sessioni (Impostazioni → Sicurezza) ───────────────────────
// Elenco e revoca senza token: la lista di Better Auth (/list-sessions)
// restituisce i token e chiede una sessione fresca anche solo per guardare.

const SESSION_ID_RE = /^[0-9a-f-]{36}$/i;

function currentSessionId(c: Context): string | null {
  const session = c.get('authSession') as { id?: string } | undefined;
  return session?.id ?? null;
}

// GET /api/auth/sessions — sessioni aperte dell'admin, la corrente in cima.
auth.get('/sessions', authMiddleware, async (c) => {
  const userId = currentUserId(c);
  if (!userId) return c.json({ error: adminMessage(c, 'authRequired') }, 401);
  const current = currentSessionId(c);
  const rows = await sql<Array<Record<string, unknown>>>`
    SELECT id, ip_address, user_agent, created_at, updated_at, expires_at
    FROM auth_sessions
    WHERE user_id = ${userId} AND expires_at > now()
    ORDER BY updated_at DESC
  `;
  const sessions = rows
    .map((r) => ({ ...r, current: r.id === current }))
    .sort((a, b) => Number(b.current) - Number(a.current));
  return c.json({ sessions });
});

// DELETE /api/auth/sessions/:id — chiude una sessione (anche quella corrente).
auth.delete('/sessions/:id', authMiddleware, async (c) => {
  const userId = currentUserId(c);
  if (!userId) return c.json({ error: adminMessage(c, 'authRequired') }, 401);
  const id = c.req.param('id');
  if (!SESSION_ID_RE.test(id)) return c.json({ error: 'id non valido' }, 400);
  const deleted = await sql`DELETE FROM auth_sessions WHERE id = ${id} AND user_id = ${userId} RETURNING id`;
  if (!deleted.length) return c.json({ error: 'Sessione non trovata' }, 404);
  return c.json({ success: true, current: id === currentSessionId(c) });
});

// POST /api/auth/sessions/revoke-others — esce da tutti gli altri dispositivi.
auth.post('/sessions/revoke-others', authMiddleware, async (c) => {
  const userId = currentUserId(c);
  if (!userId) return c.json({ error: adminMessage(c, 'authRequired') }, 401);
  const current = currentSessionId(c);
  const deleted = current
    ? await sql`DELETE FROM auth_sessions WHERE user_id = ${userId} AND id <> ${current} RETURNING id`
    : await sql`DELETE FROM auth_sessions WHERE user_id = ${userId} RETURNING id`;
  return c.json({ success: true, revoked: deleted.length });
});

// POST /api/auth/logout — chiude la sessione Better Auth del cookie e
// cancella i cookie dell'accesso precedente, se ci sono ancora.
auth.post('/logout', async (c) => {
  for (const cookie of await signOutAdmin(c.req.raw.headers)) c.header('Set-Cookie', cookie, { append: true });
  const legacy = (c.req.header('cookie') || '').match(new RegExp(`(?:^|;\\s*)${ADMIN_REFRESH_COOKIE_NAME}=([^;]+)`));
  await revokeAdminSession(legacy?.[1] ?? null);
  clearAuthCookie(c);
  clearAdminRefreshCookie(c);
  return c.json({ success: true });
});

// GET /api/auth/profile — get logged-in user's profile.
// Uses authMiddleware (role check + 30-min session timeout) instead of a manual
// jwtVerify, so it is consistent with every other protected route (SEC-12).
auth.get('/profile', authMiddleware, async (c) => {
  const user = (c as any).get('user') as { id: string };
  const rows = await sql`
    SELECT p.role_title, p.bio, p.socials
    FROM profiles p
    WHERE p.id = ${user.id}
    LIMIT 1
  `;
  return c.json({ profile: rows[0] || null });
});

// PUT /api/auth/profile — update logged-in user's profile.
// Only role_title/bio/socials are accepted (explicit allowlist, no mass-assign).
auth.put('/profile', authMiddleware, async (c) => {
  const user = (c as any).get('user') as { id: string };
  const { role_title, bio, socials } = await c.req.json();

  await sql`
    UPDATE profiles SET ${sql({
      role_title: role_title || null,
      bio: bio || null,
      socials: socials?.length > 0 ? socials : null,
    })}
    WHERE id = ${user.id}
  `;

  return c.json({ success: true });
});

// GET /api/auth/setup-status — check if first-time setup is needed
auth.get('/setup-status', async (c) => {
  const rows = await sql`SELECT COUNT(*)::int AS count FROM users WHERE role = 'admin'`;
  const hasAdmin = (rows[0]?.count ?? 0) > 0;
  return c.json({ needs_setup: !hasAdmin });
});

// POST /api/auth/setup — crea il primo admin (solo se non ce n'è nessuno).
// Non apre la sessione: l'admin passa al login, dove si accede con la password
// appena scelta e poi si registra la passkey. Rate limit come il vecchio login
// (BK-14), contro i tentativi nella finestra di setup.
auth.post('/setup', setupRateLimit, async (c) => {
  const { email, password, full_name } = await c.req.json();

  if (!email || !password) {
    return c.json({ error: adminMessage(c, 'emailPasswordRequired') }, 400);
  }

  if (typeof password !== 'string' || password.length < 12) {
    return c.json({ error: 'La password deve avere almeno 12 caratteri' }, 400);
  }

  const password_hash = await bcrypt.hash(password, 12);
  const id = crypto.randomUUID();
  const emailNorm = String(email).toLowerCase().trim();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const created = await sql.begin(async (tx: any) => {
    // Guardia atomica: inserisce solo se non esiste ancora un admin (niente TOCTOU).
    const inserted = await tx`
      INSERT INTO users (id, email, password_hash, full_name, role)
      SELECT ${id}, ${emailNorm}, ${password_hash}, ${full_name || null}, 'admin'
      WHERE NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin')
      RETURNING id
    `;
    if (!inserted.length) return false;
    // Account "credential" di Better Auth: account_id = id utente.
    await tx`
      INSERT INTO auth_accounts (id, user_id, account_id, provider_id, password)
      VALUES (gen_random_uuid(), ${id}, ${id}, 'credential', ${password_hash})
    `;
    await tx`
      INSERT INTO profiles (id, email, full_name, role)
      VALUES (${id}, ${emailNorm}, ${full_name || null}, 'admin')
      ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, full_name = EXCLUDED.full_name, role = EXCLUDED.role
    `;
    return true;
  });

  if (!created) {
    return c.json({ error: 'Setup già completato. Usa il login.' }, 403);
  }

  return c.json({
    user: { id, email: emailNorm, role: 'admin', full_name: full_name || null, ui_locale: 'it' },
    next: 'login',
  }, 201);
});
