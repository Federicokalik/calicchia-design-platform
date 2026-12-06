/**
 * Messaggi per chi usa il gestionale quando un servizio non è configurato
 * sul server (piano §9.4, F8: niente gergo tecnico nell'interfaccia).
 *
 * Il nome della variabile d'ambiente che manca è un dettaglio per chi
 * gestisce il server: va nel log, mai nel testo mostrato in un toast o in
 * Impostazioni.
 */
import { logger } from './logger';

const log = logger.child({ scope: 'config' });

/** Il rimando uguale per tutti i messaggi di configurazione mancante. */
export const ASK_SERVER_ADMIN = 'contatta chi gestisce il server';

/**
 * Registra nel log le variabili mancanti e restituisce il messaggio per
 * l'utente, già in italiano semplice.
 *
 *   return c.json({ error: notConfigured('Pagamenti con carta non configurati', 'STRIPE_SECRET_KEY') }, 400);
 *   → "Pagamenti con carta non configurati: contatta chi gestisce il server."
 */
export function notConfigured(what: string, envVars: string | readonly string[], detail?: unknown): string {
  const vars = typeof envVars === 'string' ? [envVars] : [...envVars];
  log.warn({ env: vars, ...(detail === undefined ? {} : { detail: detail instanceof Error ? detail.message : detail }) }, `${what}: configurazione mancante sul server`);
  return `${what}: ${ASK_SERVER_ADMIN}.`;
}
