/**
 * Fase 2 — accesso all'admin con Better Auth.
 *
 * Prima: JWT di 12 ore con 30 minuti di inattività, "ricordami" solo con TOTP,
 * revoca dell'intera sessione per un falso riuso del refresh. Risultato: il
 * pannello buttava fuori dopo pochi giorni (o dopo mezz'ora).
 *
 * Qui:
 *  - login con password su /api/identity, cookie di sessione nel database;
 *  - sessione scorrevole: scaduto updateAge, la scadenza torna a +90 giorni;
 *  - sessione revocata o scaduta → 401 subito; logout chiude la sessione;
 *  - solo gli admin ottengono una sessione, con qualunque metodo;
 *  - TOTP dell'accesso precedente migrato: stessa app di autenticazione;
 *  - il cookie auth_token di prima non vale più; il JWT interno sì (Bearer).
 */

import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import bcrypt from 'bcrypt';
import { onBeforeDatabaseClose, onDatabaseReady, sql, useTestDatabase } from '../helpers/db';
import {
  TEST_ADMIN,
  TEST_ADMIN_PASSWORD,
  adminSessionCookies,
  api,
  app,
  cookiesFromSetCookie,
  ensureTestAdminCredential,
  signTestToken,
  testAdminOrigin,
} from '../helpers/http';
import { encryptSecret } from '../../src/lib/crypto';
import { migrateLegacyMfa } from '../../src/lib/auth/legacy-mfa';
import { SESSION_EXPIRES_IN_SECONDS } from '../../src/lib/auth/better-auth';

useTestDatabase();

const createdUsers: string[] = [];
onDatabaseReady(async () => {
  await ensureTestAdminCredential();
});
onBeforeDatabaseClose(async () => {
  await sql`DELETE FROM auth_sessions WHERE user_id = ${TEST_ADMIN.id}::uuid`;
  if (createdUsers.length) {
    await sql`DELETE FROM profiles WHERE id = ANY(${createdUsers}::uuid[])`;
    await sql`DELETE FROM users WHERE id = ANY(${createdUsers}::uuid[])`;
  }
});

const cookieHeader = (cookies: Array<{ name: string; value: string }>) =>
  cookies.map((c) => `${c.name}=${c.value}`).join('; ');

async function identity(path: string, body: unknown, cookies: Array<{ name: string; value: string }> = []) {
  const res = await app.request(`/api/identity${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: testAdminOrigin(),
      ...(cookies.length ? { cookie: cookieHeader(cookies) } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try { json = JSON.parse(text); } catch { /* corpo non JSON */ }
  return { status: res.status, json, text, cookies: cookiesFromSetCookie(res.headers.getSetCookie()) };
}

async function me(cookies: Array<{ name: string; value: string }>) {
  return app.request('/api/auth/me', { headers: { cookie: cookieHeader(cookies) } });
}

/** Codice TOTP (RFC 6238: SHA-1, 6 cifre, 30 s) da un segreto base32. */
function totp(base32: string, at = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of base32) bits += alphabet.indexOf(ch).toString(2).padStart(5, '0');
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const hmac = createHmac('sha1', Buffer.from(bytes)).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return (code % 1_000_000).toString().padStart(6, '0');
}

async function createUser(opts: { role: 'admin' | 'user'; password: string; legacyTotp?: string }) {
  const id = randomUUID();
  const email = `auth-${id.slice(0, 8)}@caldes.test`;
  const hash = await bcrypt.hash(opts.password, 4);
  await sql`
    INSERT INTO users (id, email, password_hash, full_name, role, mfa_enabled, mfa_secret)
    VALUES (${id}, ${email}, ${hash}, 'Utente di prova', ${opts.role}, ${!!opts.legacyTotp},
            ${opts.legacyTotp ? encryptSecret(opts.legacyTotp) : null})
  `;
  await sql`INSERT INTO profiles (id, email, full_name, role) VALUES (${id}, ${email}, 'Utente di prova', ${opts.role})`;
  await sql`
    INSERT INTO auth_accounts (id, user_id, account_id, provider_id, password)
    VALUES (gen_random_uuid(), ${id}, ${id}, 'credential', ${hash})
  `;
  createdUsers.push(id);
  return { id, email };
}

describe('login con password e sessione', () => {
  test('login → cookie di sessione → /api/auth/me; password errata → 401', async () => {
    const bad = await identity('/sign-in/email', { email: TEST_ADMIN.email, password: 'password-sbagliata' });
    assert.equal(bad.status, 401, bad.text);
    assert.equal(bad.cookies.length, 0);

    const cookies = await adminSessionCookies();
    const res = await me(cookies);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { user: { id: string; passkey_count: number } };
    assert.equal(body.user.id, TEST_ADMIN.id);
    assert.equal(typeof body.user.passkey_count, 'number');

    // Una rotta protetta qualunque accetta la sessione.
    const dash = await app.request('/api/notifications/unread-count', { headers: { cookie: cookieHeader(cookies) } });
    assert.equal(dash.status, 200);
  });

  test('sessione scorrevole: passato updateAge la scadenza torna a 90 giorni', async () => {
    const cookies = await adminSessionCookies();
    // Sessione vecchia di due giorni, con 10 giorni residui.
    const [session] = await sql<Array<{ id: string }>>`
      UPDATE auth_sessions
      SET updated_at = now() - interval '2 days', expires_at = now() + interval '10 days'
      WHERE id = (SELECT id FROM auth_sessions WHERE user_id = ${TEST_ADMIN.id}::uuid ORDER BY created_at DESC LIMIT 1)
      RETURNING id
    `;
    const res = await me(cookies);
    assert.equal(res.status, 200);
    const [after] = await sql<Array<{ expires_at: Date }>>`SELECT expires_at FROM auth_sessions WHERE id = ${session.id}`;
    const remainingDays = (after.expires_at.getTime() - Date.now()) / 86_400_000;
    assert.ok(remainingDays > SESSION_EXPIRES_IN_SECONDS / 86_400 - 1, `scadenza rinnovata a ~90 giorni, ora ${remainingDays.toFixed(1)}`);
    assert.ok(res.headers.getSetCookie().length > 0, 'il cookie rinnovato torna al browser');
  });

  test('sessione scaduta o revocata → 401 subito; logout chiude la sessione', async () => {
    const expired = await adminSessionCookies();
    await sql`
      UPDATE auth_sessions SET expires_at = now() - interval '1 minute'
      WHERE id = (SELECT id FROM auth_sessions WHERE user_id = ${TEST_ADMIN.id}::uuid ORDER BY created_at DESC LIMIT 1)
    `;
    assert.equal((await me(expired)).status, 401);

    const revoked = await adminSessionCookies();
    await sql`DELETE FROM auth_sessions WHERE id = (SELECT id FROM auth_sessions WHERE user_id = ${TEST_ADMIN.id}::uuid ORDER BY created_at DESC LIMIT 1)`;
    assert.equal((await me(revoked)).status, 401);

    const live = await adminSessionCookies();
    const before = await sql`SELECT count(*)::int AS n FROM auth_sessions WHERE user_id = ${TEST_ADMIN.id}::uuid`;
    const out = await app.request('/api/auth/logout', {
      method: 'POST',
      headers: { cookie: cookieHeader(live), origin: testAdminOrigin() },
    });
    assert.equal(out.status, 200);
    const after = await sql`SELECT count(*)::int AS n FROM auth_sessions WHERE user_id = ${TEST_ADMIN.id}::uuid`;
    assert.equal(after[0].n, before[0].n - 1);
    assert.equal((await me(live)).status, 401);
  });

  test('un utente non admin non ottiene la sessione', async () => {
    const user = await createUser({ role: 'user', password: 'password-di-prova-lunga' });
    const res = await identity('/sign-in/email', { email: user.email, password: 'password-di-prova-lunga' });
    assert.equal(res.status, 403, res.text);
    assert.equal(res.cookies.filter((c) => c.name.includes('session_token')).length, 0);
    const rows = await sql`SELECT 1 FROM auth_sessions WHERE user_id = ${user.id}`;
    assert.equal(rows.length, 0);
  });

  test('nessuna registrazione dall\'esterno', async () => {
    const res = await identity('/sign-up/email', { email: `nuovo-${randomUUID().slice(0, 6)}@caldes.test`, password: 'password-di-prova-lunga', name: 'X' });
    assert.notEqual(res.status, 200);
  });
});

describe('TOTP dell\'accesso precedente', () => {
  test('migrato a Better Auth: password → secondo fattore → codice della stessa app', async () => {
    const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
    const user = await createUser({ role: 'admin', password: 'password-con-totp-lunga', legacyTotp: secret });

    const result = await migrateLegacyMfa();
    assert.ok(result.migrated >= 1);
    assert.equal((await migrateLegacyMfa()).migrated, 0, 'idempotente');

    const step1 = await identity('/sign-in/email', { email: user.email, password: 'password-con-totp-lunga' });
    assert.equal(step1.status, 200, step1.text);
    assert.equal(step1.json.twoFactorRedirect, true, 'serve il secondo fattore');
    assert.equal(step1.cookies.filter((c) => c.name.endsWith('session_token')).length, 0, 'nessuna sessione prima del TOTP');

    const wrong = await identity('/two-factor/verify-totp', { code: '000000' }, step1.cookies);
    assert.notEqual(wrong.status, 200);

    const step2 = await identity('/two-factor/verify-totp', { code: totp(secret) }, step1.cookies);
    assert.equal(step2.status, 200, step2.text);
    const session = step2.cookies.filter((c) => c.name.endsWith('session_token'));
    assert.equal(session.length, 1);
    assert.equal((await me(session)).status, 200);
  });
});

describe('accesso precedente e chiamate interne', () => {
  test('il cookie auth_token non vale più; il JWT interno (Bearer) sì; /api/auth/login → 410', async () => {
    const jwt = await signTestToken();
    const viaCookie = await app.request('/api/notifications/unread-count', { headers: { cookie: `auth_token=${jwt}` } });
    assert.equal(viaCookie.status, 401);

    const viaBearer = await api.get('/api/notifications/unread-count', { auth: 'admin' });
    assert.equal(viaBearer.status, 200);

    const old = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: TEST_ADMIN.email, password: TEST_ADMIN_PASSWORD }),
    });
    assert.equal(old.status, 410);
  });
});
