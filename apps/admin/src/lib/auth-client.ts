/**
 * Client di Better Auth per l'admin (fase 2). L'API lo monta su /api/identity
 * della stessa origine (nginx in produzione, proxy di Vite in sviluppo).
 *
 *  - passkey: accesso principale (Face ID, Touch ID, Windows Hello,
 *    Vaultwarden/Bitwarden);
 *  - password + TOTP (o codice di recupero) come alternativa;
 *  - sessioni di 90 giorni rinnovate a ogni uso: nessun refresh lato client.
 */

import { createAuthClient } from 'better-auth/react';
import { twoFactorClient } from 'better-auth/client/plugins';
import { passkeyClient } from '@better-auth/passkey/client';

export const authClient = createAuthClient({
  baseURL: typeof window !== 'undefined' ? window.location.origin : 'http://localhost:5173',
  basePath: '/api/identity',
  plugins: [twoFactorClient(), passkeyClient()],
});

/** Errore restituito dal client di Better Auth ({ error: { code, message, status } }). */
export interface AuthClientError {
  code?: string;
  message?: string;
  status?: number;
}

/** Messaggi in italiano per i codici di errore che l'admin può incontrare. */
const MESSAGES: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: 'Email o password non corretti.',
  INVALID_TWO_FACTOR_CODE: 'Codice non valido.',
  INVALID_CODE: 'Codice non valido.',
  INVALID_BACKUP_CODE: 'Codice di recupero non valido.',
  TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: 'Troppi tentativi: riprova tra qualche minuto.',
  SESSION_NOT_FRESH: 'Per questa operazione conferma di nuovo la tua identità.',
  INVALID_PASSWORD: 'Password non corretta.',
  PASSWORD_TOO_SHORT: 'La password deve avere almeno 12 caratteri.',
  PASSKEY_NOT_FOUND: 'Passkey non riconosciuta: usa la password o un\'altra passkey.',
  AUTHENTICATION_FAILED: 'Accesso con passkey non riuscito.',
  FAILED_TO_VERIFY_REGISTRATION: 'Registrazione della passkey non riuscita.',
};

export function authErrorMessage(error: AuthClientError | null | undefined, fallback = 'Operazione non riuscita'): string {
  if (!error) return fallback;
  if (error.code && MESSAGES[error.code]) return MESSAGES[error.code];
  if (error.status === 429) return 'Troppi tentativi: riprova tra qualche minuto.';
  return error.message || fallback;
}

export function isSessionNotFresh(error: AuthClientError | null | undefined): boolean {
  return error?.code === 'SESSION_NOT_FRESH';
}

/** L'utente ha annullato la richiesta del browser (dialogo della passkey chiuso). */
export function isPasskeyCancelled(error: AuthClientError | null | undefined): boolean {
  const text = `${error?.code ?? ''} ${error?.message ?? ''}`.toLowerCase();
  return text.includes('notallowederror') || text.includes('cancel') || text.includes('aborted') || text.includes('not allowed');
}

/** Nome proposto per una passkey nuova, dal dispositivo e dal browser. */
export function suggestedPasskeyName(): string {
  const ua = navigator.userAgent;
  const device = /iPhone/.test(ua) ? 'iPhone'
    : /iPad/.test(ua) ? 'iPad'
    : /Android/.test(ua) ? 'Android'
    : /Mac OS X/.test(ua) ? 'Mac'
    : /Windows/.test(ua) ? 'Windows'
    : /Linux/.test(ua) ? 'Linux'
    : 'Dispositivo';
  const browser = /Edg\//.test(ua) ? 'Edge'
    : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) ? 'Safari'
    : '';
  return browser ? `${device} · ${browser}` : device;
}
