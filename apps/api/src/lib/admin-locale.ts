import type { Context } from 'hono';

/**
 * Messaggi d'errore comuni dell'API admin. L'admin è solo in italiano
 * (fase 8): niente scelta della lingua, niente `X-Admin-Locale` né fallback
 * su `Accept-Language`. La colonna profiles.ui_locale resta ma non si legge.
 */
const messages = {
  authRequired: 'Non autorizzato',
  invalidToken: 'Token non valido',
  invalidOrExpiredToken: 'Token non valido o scaduto',
  invalidCredentials: 'Credenziali non valide',
  adminOnly: 'Accesso non autorizzato. Solo gli admin possono accedere.',
  emailPasswordRequired: 'Email e password richiesti',
  turnstileFailed: 'Verifica anti-bot fallita. Ricarica la pagina e riprova.',
  userNotFound: 'Utente non trovato',
  settingsKeyUnsupported: 'Chiave settings non supportata',
  invalidJson: 'Payload JSON non valido',
  validationFailed: 'Validazione fallita',
} as const;

export type AdminMessageKey = keyof typeof messages;

/** Messaggio in italiano. Il contesto resta nella firma per i chiamanti esistenti. */
export function adminMessage(_c: Context, key: AdminMessageKey): string {
  return messages[key];
}
