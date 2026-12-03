/**
 * Accesso all'admin con Better Auth (fase 2, docs/refactoring-piano.md §2).
 *
 *  - Sessioni nel database (auth_sessions), scorrevoli: durano 90 giorni e si
 *    rinnovano a ogni uso (una volta al giorno al massimo). Finché il pannello
 *    si apre almeno ogni tre mesi, la sessione non scade.
 *  - Passkey (WebAuthn) come accesso principale: Face ID, Touch ID, Windows
 *    Hello o il password manager (Vaultwarden/Bitwarden). Vale già come
 *    secondo fattore, quindi non chiede il TOTP.
 *  - Password + TOTP come alternativa, con codici di recupero cifrati.
 *  - Solo gli utenti con role = 'admin' ottengono una sessione; nessuna
 *    registrazione dall'esterno (il primo admin lo crea /api/auth/setup).
 *
 * Montato su /api/identity (app.ts): le rotte /api/auth/* restano quelle
 * dell'app (me, profilo, lingua, setup, logout).
 *
 * Tabelle: users (esistente, UUID) + auth_sessions, auth_accounts,
 * auth_verifications, auth_passkeys, auth_two_factors (migrazione 178).
 */

import { createHmac } from 'node:crypto';
import bcrypt from 'bcrypt';
import { betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { twoFactor } from 'better-auth/plugins';
import { passkey } from '@better-auth/passkey';
import { Pool } from 'pg';
import { sql } from '../../db';
import { captcha } from '../captcha';
import { logger } from '../logger';

const log = logger.child({ scope: 'better-auth' });

export const AUTH_BASE_PATH = '/api/identity';

/** 90 giorni: durata della sessione, rinnovata a ogni uso. */
export const SESSION_EXPIRES_IN_SECONDS = 60 * 60 * 24 * 90;
/** La scadenza si sposta in avanti al massimo una volta al giorno. */
export const SESSION_UPDATE_AGE_SECONDS = 60 * 60 * 24;
/**
 * Le operazioni di sicurezza (aggiungere o eliminare una passkey, cambiare la
 * password, attivare o spegnere il TOTP, revocare sessioni) chiedono un accesso
 * fatto negli ultimi 15 minuti; l'admin chiede di confermare con la passkey.
 */
export const SESSION_FRESH_AGE_SECONDS = 60 * 15;

const BCRYPT_COST = 12;

/**
 * Segreto di Better Auth (firma dei cookie, cifratura di segreto TOTP e codici
 * di recupero). BETTER_AUTH_SECRET se impostato; altrimenti derivato da
 * JWT_SECRET, così il deploy non richiede una variabile nuova. Cambiarlo
 * invalida le sessioni e rende illeggibile il TOTP salvato.
 */
export function betterAuthSecret(): string {
  const explicit = process.env.BETTER_AUTH_SECRET?.trim();
  if (explicit) return explicit;
  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret) throw new Error('BETTER_AUTH_SECRET o JWT_SECRET sono obbligatori');
  return createHmac('sha256', jwtSecret).update('caldes:better-auth:v1').digest('base64url');
}

/** Origine pubblica dell'admin: l'admin passa /api/ all'API (nginx), quindi è anche l'origine di Better Auth. */
export function adminOrigin(): string {
  const raw = process.env.ADMIN_URL?.trim() || 'http://localhost:5173';
  return new URL(raw).origin;
}

function trustedOrigins(): string[] {
  const fromCors = (process.env.CORS_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return Array.from(new Set([adminOrigin(), ...fromCors]));
}

/** Pool `pg` dedicato e piccolo: Better Auth usa Kysely, il resto dell'API postgres.js. */
function createAuthPool(): Pool {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL environment variable is required');
  const pool = new Pool({
    connectionString,
    max: Number.parseInt(process.env.AUTH_DB_POOL_MAX || '3', 10) || 3,
    idleTimeoutMillis: 20_000,
    application_name: 'caldes-api-auth',
  });
  pool.on('error', (err) => log.error({ err }, 'errore del pool pg di Better Auth'));
  return pool;
}

export const authPool = createAuthPool();

/** Rifiuta la sessione a chi non è admin, con qualunque metodo di accesso. */
async function assertAdmin(userId: string): Promise<void> {
  const [row] = await sql<Array<{ role: string | null }>>`SELECT role FROM users WHERE id = ${userId}`;
  if (row?.role !== 'admin') {
    throw new APIError('FORBIDDEN', { message: 'Accesso riservato agli amministratori' });
  }
}

/** Turnstile (o Cap) sul login con password, con la stessa configurazione di prima (siteKeyId admin_login). */
const captchaOnPasswordSignIn = createAuthMiddleware(async (ctx) => {
  if (ctx.path !== '/sign-in/email') return;
  const token = ctx.headers?.get('x-captcha-response') ?? '';
  const ip = ctx.headers?.get('cf-connecting-ip')
    ?? ctx.headers?.get('x-forwarded-for')?.split(',')[0]?.trim()
    ?? ctx.headers?.get('x-real-ip')
    ?? undefined;
  const result = await captcha.verify(token, { remoteIp: ip, siteKeyId: 'admin_login' });
  if (!result.ok) {
    throw new APIError('FORBIDDEN', { message: 'Verifica anti-bot non riuscita: ricarica la pagina e riprova.' });
  }
});

function createAuth() {
  const origin = adminOrigin();
  const rpID = process.env.PASSKEY_RP_ID?.trim() || new URL(origin).hostname;

  return betterAuth({
    appName: 'Calicchia Design',
    baseURL: origin,
    basePath: AUTH_BASE_PATH,
    secret: betterAuthSecret(),
    trustedOrigins: trustedOrigins(),
    database: authPool,
    telemetry: { enabled: false },

    user: {
      modelName: 'users',
      fields: {
        name: 'full_name',
        emailVerified: 'email_verified',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
      additionalFields: {
        role: { type: 'string', required: false, input: false },
      },
    },
    session: {
      modelName: 'auth_sessions',
      fields: {
        userId: 'user_id',
        expiresAt: 'expires_at',
        ipAddress: 'ip_address',
        userAgent: 'user_agent',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
      expiresIn: SESSION_EXPIRES_IN_SECONDS,
      updateAge: SESSION_UPDATE_AGE_SECONDS,
      freshAge: SESSION_FRESH_AGE_SECONDS,
    },
    account: {
      modelName: 'auth_accounts',
      fields: {
        userId: 'user_id',
        accountId: 'account_id',
        providerId: 'provider_id',
        accessToken: 'access_token',
        refreshToken: 'refresh_token',
        idToken: 'id_token',
        accessTokenExpiresAt: 'access_token_expires_at',
        refreshTokenExpiresAt: 'refresh_token_expires_at',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
      accountLinking: { enabled: false },
    },
    verification: {
      modelName: 'auth_verifications',
      fields: {
        expiresAt: 'expires_at',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
    },

    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      // Hash di oggi: bcrypt (users.password_hash copiato in auth_accounts).
      password: {
        hash: (password) => bcrypt.hash(password, BCRYPT_COST),
        verify: ({ hash, password }) => bcrypt.compare(password, hash),
      },
    },

    advanced: {
      cookiePrefix: 'caldes',
      useSecureCookies: process.env.NODE_ENV === 'production',
      database: { generateId: 'uuid' },
      ipAddress: { ipAddressHeaders: ['cf-connecting-ip', 'x-forwarded-for', 'x-real-ip'] },
    },

    rateLimit: {
      // Memoria del processo: una sola replica dell'API (DEPLOY.md).
      customRules: {
        '/sign-in/email': { window: 15 * 60, max: 5 },
        '/two-factor/verify-totp': { window: 15 * 60, max: 10 },
        '/two-factor/verify-backup-code': { window: 15 * 60, max: 5 },
        '/passkey/verify-authentication': { window: 15 * 60, max: 20 },
      },
    },

    hooks: { before: captchaOnPasswordSignIn },

    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            await assertAdmin(String(session.userId));
            return { data: session };
          },
        },
      },
    },

    plugins: [
      twoFactor({
        issuer: 'Calicchia Design Admin',
        backupCodeOptions: { amount: 10, storeBackupCodes: 'encrypted' },
        schema: {
          // Il flag di oggi: un TOTP attivo resta attivo dopo la migrazione.
          user: { fields: { twoFactorEnabled: 'mfa_enabled' } },
          twoFactor: {
            modelName: 'auth_two_factors',
            fields: {
              userId: 'user_id',
              backupCodes: 'backup_codes',
              failedVerificationCount: 'failed_verification_count',
              lockedUntil: 'locked_until',
            },
          },
        },
      }),
      passkey({
        rpID,
        rpName: 'Calicchia Design Admin',
        origin,
        // Credenziali individuabili: l'accesso con passkey non chiede l'email,
        // e Vaultwarden/Bitwarden le propone come passkey salvate.
        authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
        schema: {
          passkey: {
            modelName: 'auth_passkeys',
            fields: {
              publicKey: 'public_key',
              userId: 'user_id',
              credentialID: 'credential_id',
              deviceType: 'device_type',
              backedUp: 'backed_up',
              createdAt: 'created_at',
            },
          },
        },
      }),
    ],
  });
}

// L'istanza resta privata: il suo tipo inferito cita pacchetti interni di
// Better Auth e romperebbe l'emissione delle dichiarazioni. Il resto dell'API
// usa le funzioni qui sotto, con tipi espliciti.
const auth = createAuth();

/** Sessione admin come la vede il resto dell'API. */
export interface AdminAuthSession {
  session: {
    id: string;
    token: string;
    userId: string;
    expiresAt: Date;
    createdAt: Date;
    updatedAt: Date;
    ipAddress: string | null;
    userAgent: string | null;
  };
  user: {
    id: string;
    email: string;
    name: string | null;
    role: string | null;
    twoFactorEnabled: boolean;
  };
}

/** Handler HTTP di Better Auth, montato su /api/identity/*. */
export function authHandler(request: Request): Promise<Response> {
  return auth.handler(request);
}

/**
 * Sessione dal cookie della richiesta, o null. Rinnova la scadenza quando è
 * passato updateAge: in quel caso `headers` contiene il Set-Cookie aggiornato
 * da inoltrare nella risposta.
 */
export async function getAdminSession(requestHeaders: Headers): Promise<{ data: AdminAuthSession | null; headers: Headers | null }> {
  const res = await auth.api.getSession({ headers: requestHeaders, returnHeaders: true });
  const raw = res.response as unknown as {
    session: Record<string, unknown>;
    user: Record<string, unknown>;
  } | null;
  if (!raw?.session || !raw.user) return { data: null, headers: res.headers ?? null };
  const s = raw.session;
  const u = raw.user;
  return {
    data: {
      session: {
        id: String(s.id),
        token: String(s.token),
        userId: String(s.userId),
        expiresAt: new Date(s.expiresAt as string | Date),
        createdAt: new Date(s.createdAt as string | Date),
        updatedAt: new Date(s.updatedAt as string | Date),
        ipAddress: (s.ipAddress as string | null | undefined) ?? null,
        userAgent: (s.userAgent as string | null | undefined) ?? null,
      },
      user: {
        id: String(u.id),
        email: String(u.email),
        name: (u.name as string | null | undefined) ?? null,
        role: (u.role as string | null | undefined) ?? null,
        twoFactorEnabled: u.twoFactorEnabled === true,
      },
    },
    headers: res.headers ?? null,
  };
}

/**
 * Cifra un valore con la stessa chiave che Better Auth usa per il segreto TOTP
 * e i codici di recupero (migrazione del TOTP di prima, lib/auth/legacy-mfa.ts).
 */
export async function encryptForBetterAuth(data: string): Promise<string> {
  const { symmetricEncrypt } = await import('better-auth/crypto');
  const ctx = await auth.$context;
  return symmetricEncrypt({ key: ctx.secretConfig, data });
}

/** Chiude la sessione del cookie; restituisce i Set-Cookie che la cancellano. */
export async function signOutAdmin(requestHeaders: Headers): Promise<string[]> {
  try {
    const res = await auth.api.signOut({ headers: requestHeaders, returnHeaders: true });
    return res.headers?.getSetCookie?.() ?? [];
  } catch {
    // Nessuna sessione valida: niente da chiudere.
    return [];
  }
}

/** Chiude il pool `pg` dell'auth (shutdown e fine dei test). */
export async function closeAuthPool(): Promise<void> {
  await authPool.end();
}
